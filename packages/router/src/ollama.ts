import { z } from 'zod';
import { ProviderError, type ChatTurn, type ClientTool, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult, type ToolAnswer } from './provider.ts';

const MAX_TOOL_ROUNDS = 8;
/** A local model is named with this in front ("ollama/qwen3:14b"), so its name cannot be taken for a cloud model's. */
export const LOCAL_PREFIX = 'ollama/';
const bare = (model: string) => (model.startsWith(LOCAL_PREFIX) ? model.slice(LOCAL_PREFIX.length) : model);

interface Message {
  role: string;
  content: string;
  images?: string[];
  thinking?: string;
  tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[];
  tool_name?: string;
  tool_call_id?: string;
}
interface Line {
  message?: Message;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/** The conversation as Ollama messages, the system prompt first. A picture rides on its turn as bare base64. */
export function toOllamaMessages(system: string, turns: ChatTurn[]): Message[] {
  const out: Message[] = system ? [{ role: 'system', content: system }] : [];
  for (const t of turns) {
    if (typeof t.content === 'string') {
      out.push({ role: t.role, content: t.content });
      continue;
    }
    const content = t.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
    const images = t.role === 'user' ? t.content.filter((p) => p.type === 'image').map((p) => p.data) : [];
    out.push({ role: t.role, content, ...(images.length ? { images } : {}) });
  }
  return out;
}

export function ollamaTools(tools: ClientTool[]): unknown[] {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: { ...t.inputSchema, type: 'object' } } }));
}

/** Each line of a newline-delimited JSON body. */
async function* ndjson(body: ReadableStream<Uint8Array>): AsyncGenerator<Line> {
  const decoder = new TextDecoder();
  let buffer = '';
  const take = function* (final: boolean): Generator<Line> {
    const lines = buffer.split('\n');
    buffer = final ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line) as Line;
      } catch {
        // A line that is not JSON carries nothing for us.
      }
    }
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* take(false);
  }
  buffer += decoder.decode();
  yield* take(true);
}

/** The models the local server has, each with the prefix. Empty when it cannot be reached. */
export async function listOllamaModels(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return [];
    const body = (await res.json()) as { models?: { name?: unknown }[] };
    return (body.models ?? []).flatMap((m) => (typeof m.name === 'string' && m.name && !/embed/i.test(m.name) ? [`${LOCAL_PREFIX}${m.name}`] : []));
  } catch {
    return [];
  }
}

/**
 * A model on the owner's own hardware, through an Ollama server. Nothing here leaves for a cloud service, and
 * nothing is charged. It cannot search the web. `context` is how many tokens of conversation the model is given
 * room for: Ollama's own default is small enough to cut her instructions and memories off without saying so.
 */
export function createOllamaProvider(opts: { baseUrl: string; context?: number; fetchFn?: typeof fetch }): Provider {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/api/chat`;
  const options = { num_ctx: opts.context && opts.context > 0 ? Math.floor(opts.context) : 16384 };
  const send = async (body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> => {
    let res: Response;
    try {
      res = await (opts.fetchFn ?? fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ProviderError('Could not reach the local model server. Check that Ollama is running and OLLAMA_URL is right.');
    }
    if (res.ok) return res;
    // Ollama's own error text comes from the owner's machine and says what to do, but only a known case is shown.
    const said = await res.text().catch(() => '');
    if (res.status === 400 && /does not support tools/i.test(said)) throw new ProviderError('no-tools', 400);
    if (res.status === 404) throw new ProviderError(`The local model server does not have ${String(body.model)}. Pull it with "ollama pull ${String(body.model)}", or choose another model under Me.`, 404);
    throw new ProviderError(`The local model server returned an error (${res.status}).`, res.status);
  };

  return {
    name: 'local',

    async stream(req: StreamRequest): Promise<StreamResult> {
      let tools = req.tools?.length && req.onTool ? ollamaTools(req.tools) : undefined;
      const messages = toOllamaMessages(req.system, req.messages);
      const usage = { inputTokens: 0, outputTokens: 0 };
      const maxRounds = Math.max(1, req.maxToolRounds ?? MAX_TOOL_ROUNDS);
      let text = '';
      let gap = false;
      let rounds = 0;
      let stopped = false;
      let toolsSpent = false;
      let reason = '';
      for (;;) {
        let res: Response;
        try {
          res = await send({ model: bare(req.model), messages, stream: true, options, ...(tools ? { tools } : {}) }, req.signal);
        } catch (err) {
          // A model that cannot call tools still answers; she simply has none for this reply.
          if (!(err instanceof ProviderError && err.message === 'no-tools' && tools)) throw err;
          tools = undefined;
          continue;
        }
        if (!res.body) throw new ProviderError('The local model server returned an empty answer.');
        const said: Message = { role: 'assistant', content: '' };
        let finished = false;
        for await (const line of ndjson(res.body)) {
          if (line.error) throw new ProviderError('The local model stopped part-way. Check the Ollama server.');
          const part = line.message;
          if (part?.thinking) said.thinking = (said.thinking ?? '') + part.thinking;
          if (part?.tool_calls?.length) said.tool_calls = [...(said.tool_calls ?? []), ...part.tool_calls];
          if (part?.content) {
            said.content += part.content;
            const out = gap && text ? `\n\n${part.content}` : part.content;
            gap = false;
            text += out;
            req.onText(out);
          }
          if (line.done) {
            finished = true;
            reason = line.done_reason ?? '';
            usage.inputTokens += line.prompt_eval_count ?? 0;
            usage.outputTokens += line.eval_count ?? 0;
          }
        }
        if (!finished) throw new ProviderError('The local model stopped before the answer was finished. Check the Ollama server.');
        const calls = (said.tool_calls ?? []).filter((c) => c.function?.name);
        if (!calls.length || !req.onTool || rounds > maxRounds) break;
        const answers: Message[] = [];
        for (const call of calls) {
          const raw = call.function!.arguments;
          const input = typeof raw === 'string' ? safeJson(raw) : (raw ?? {});
          const answer: ToolAnswer = rounds >= maxRounds ? { text: 'Not run: you have used all the tool calls allowed in one reply. Answer with what you have.', isError: true } : await req.onTool({ name: call.function!.name!, input });
          if (rounds >= maxRounds) toolsSpent = true;
          if (answer.stop) stopped = true;
          answers.push({ role: 'tool', tool_name: call.function!.name!, ...(call.id ? { tool_call_id: call.id } : {}), content: answer.isError ? `Error: ${answer.text}` : answer.text });
        }
        if (stopped) break;
        messages.push(said, ...answers);
        rounds++;
        gap = true;
      }
      return { text, model: req.model, usage, refused: false, truncated: reason === 'length', stopped, toolsSpent };
    },

    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      const res = await send({ model: bare(req.model), messages: toOllamaMessages(req.system, [{ role: 'user', content: req.prompt }]), stream: false, options, format: z.toJSONSchema(req.schema, { target: 'draft-7' }) });
      const body = (await res.json()) as Line;
      let value: T | null = null;
      const parsed = req.schema.safeParse(safeJson(body.message?.content ?? ''));
      if (parsed.success) value = parsed.data;
      return { value, model: req.model, usage: { inputTokens: body.prompt_eval_count ?? 0, outputTokens: body.eval_count ?? 0 } };
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
