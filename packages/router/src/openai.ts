import { z } from 'zod';
import type { Effort } from './policy.ts';
import { ProviderError, type ChatTurn, type ClientTool, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult, type ToolAnswer } from './provider.ts';
import { sseJson, statusMessage } from './sse.ts';

/** As in the Claude provider: how many times she may go back to the caller's tools in one reply. */
const MAX_TOOL_ROUNDS = 8;

/** Every current model takes low to xhigh. "max" is not accepted by all of them, so it is sent as xhigh. */
export const openAiEffort = (effort: Effort): string => (effort === 'max' ? 'xhigh' : effort);

/** The conversation as Responses API input items. An image goes as a data address. */
export function toOpenAiInput(turns: ChatTurn[]): unknown[] {
  return turns.map((t) => {
    if (typeof t.content === 'string') return { role: t.role, content: t.content };
    // What she said earlier is replayed as plain words: an assistant turn carries no images.
    if (t.role === 'assistant') return { role: 'assistant', content: t.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n') };
    return {
      role: 'user',
      content: t.content.map((p) => (p.type === 'text' ? { type: 'input_text', text: p.text } : { type: 'input_image', image_url: `data:${p.mediaType};base64,${p.data}`, detail: 'auto' })),
    };
  });
}

export function openAiTools(tools: ClientTool[]): unknown[] {
  return tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: { ...t.inputSchema, type: 'object' }, strict: false }));
}

interface Item {
  type?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: { type?: string; text?: string }[];
}
interface Final {
  model?: string;
  status?: string;
  output?: Item[];
  incomplete_details?: { reason?: string } | null;
  usage?: { input_tokens?: number; output_tokens?: number };
}

const parseArgs = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
};

/**
 * OpenAI's models, through the Responses API. Nothing is stored on OpenAI's side (`store: false`): each request
 * carries the whole conversation, and between rounds of tools every item the model produced is handed back as it came.
 * It does not search the web: a reply that reads the web is given to Claude before it gets here.
 */
export function createOpenAiProvider(opts: { apiKey: string; baseUrl?: string; fetchFn?: typeof fetch }): Provider {
  const url = `${(opts.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/responses`;
  const send = async (body: unknown, signal?: AbortSignal): Promise<Response> => {
    let res: Response;
    try {
      res = await (opts.fetchFn ?? fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` }, body: JSON.stringify(body), signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ProviderError(statusMessage('OpenAI', 'OPENAI_API_KEY', 0));
    }
    if (!res.ok) throw new ProviderError(statusMessage('OpenAI', 'OPENAI_API_KEY', res.status), res.status);
    return res;
  };

  return {
    name: 'openai',

    async stream(req: StreamRequest): Promise<StreamResult> {
      const tools = req.tools?.length && req.onTool ? openAiTools(req.tools) : undefined;
      const input = toOpenAiInput(req.messages);
      const usage = { inputTokens: 0, outputTokens: 0 };
      const maxRounds = Math.max(1, req.maxToolRounds ?? MAX_TOOL_ROUNDS);
      let text = '';
      let gap = false;
      let rounds = 0;
      let stopped = false;
      let toolsSpent = false;
      let refused = false;
      let final: Final = {};
      for (;;) {
        const res = await send({ model: req.model, instructions: req.system, input, reasoning: { effort: openAiEffort(req.effort) }, store: false, stream: true, ...(tools ? { tools } : {}) }, req.signal);
        if (!res.body) throw new ProviderError('OpenAI returned an empty answer.');
        let done: Final | null = null;
        for await (const raw of sseJson(res.body)) {
          const ev = raw as { type?: string; delta?: string; response?: Final };
          if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string' && ev.delta) {
            const out = gap && text ? `\n\n${ev.delta}` : ev.delta;
            gap = false;
            text += out;
            req.onText(out);
          } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
            done = ev.response ?? {};
          } else if (ev.type === 'response.failed' || ev.type === 'error') {
            throw new ProviderError('OpenAI could not finish the answer. Try again in a moment.');
          }
        }
        if (!done) throw new ProviderError('OpenAI stopped before the answer was finished. Try again in a moment.');
        final = done;
        usage.inputTokens += final.usage?.input_tokens ?? 0;
        usage.outputTokens += final.usage?.output_tokens ?? 0;
        const output = final.output ?? [];
        if (output.some((item) => item.type === 'message' && item.content?.some((part) => part.type === 'refusal'))) refused = true;
        const calls = output.filter((item) => item.type === 'function_call' && item.call_id && item.name);
        if (!calls.length || !req.onTool || rounds > maxRounds) break;
        const answers: unknown[] = [];
        for (const call of calls) {
          const answer: ToolAnswer = rounds >= maxRounds ? { text: 'Not run: you have used all the tool calls allowed in one reply. Answer with what you have.', isError: true } : await req.onTool({ name: call.name!, input: parseArgs(call.arguments) });
          if (rounds >= maxRounds) toolsSpent = true;
          if (answer.stop) stopped = true;
          answers.push({ type: 'function_call_output', call_id: call.call_id, output: answer.isError ? `Error: ${answer.text}` : answer.text });
        }
        if (stopped) break;
        // Everything she produced goes back as it came (her reasoning items too), then the answers to her calls.
        input.push(...output, ...answers);
        rounds++;
        gap = true;
      }
      return {
        text,
        model: final.model || req.model,
        usage,
        refused,
        truncated: final.status === 'incomplete' && final.incomplete_details?.reason === 'max_output_tokens',
        stopped,
        toolsSpent,
      };
    },

    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      // Not strict: strict mode refuses optional fields, which these schemas use. The answer is checked here instead.
      const format = { type: 'json_schema', name: req.purpose, schema: z.toJSONSchema(req.schema, { target: 'draft-7' }), strict: false };
      const res = await send({ model: req.model, instructions: req.system, input: [{ role: 'user', content: req.prompt }], reasoning: { effort: openAiEffort(req.effort) }, store: false, text: { format } });
      const body = (await res.json()) as Final;
      const said = (body.output ?? []).flatMap((item) => (item.type === 'message' ? (item.content ?? []) : [])).filter((part) => part.type === 'output_text').map((part) => part.text ?? '').join('');
      let value: T | null = null;
      try {
        const parsed = req.schema.safeParse(JSON.parse(said));
        if (parsed.success) value = parsed.data;
      } catch {
        // Not JSON: treated as no answer, as a refusal is.
      }
      return { value, model: body.model || req.model, usage: { inputTokens: body.usage?.input_tokens ?? 0, outputTokens: body.usage?.output_tokens ?? 0 } };
    },
  };
}
