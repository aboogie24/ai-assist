import { z } from 'zod';
import type { Effort } from './policy.ts';
import { ProviderError, type ChatTurn, type ClientTool, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult, type ToolAnswer } from './provider.ts';
import { sseJson, statusMessage } from './sse.ts';

const MAX_TOOL_ROUNDS = 8;
/** Finish reasons that mean the answer was withheld, not finished. */
const WITHHELD = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

/** Low, medium and high are the levels every current model takes; anything above is sent as high. */
export const geminiLevel = (effort: Effort): string => (effort === 'low' ? 'LOW' : effort === 'medium' ? 'MEDIUM' : 'HIGH');

interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name?: string; args?: unknown };
  [key: string]: unknown;
}
interface Chunk {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
}

/** The conversation as Gemini contents. The image goes before the words beside it; a GIF, which Gemini cannot read, is named instead. */
export function toGeminiContents(turns: ChatTurn[]): { role: 'user' | 'model'; parts: Part[] }[] {
  return turns.map((t) => {
    const role = t.role === 'assistant' ? ('model' as const) : ('user' as const);
    if (typeof t.content === 'string') return { role, parts: [{ text: t.content }] };
    const images = t.content.filter((p) => p.type === 'image');
    const words = t.content.filter((p) => p.type === 'text').map((p) => ({ text: p.text }));
    if (role === 'model') return { role, parts: words };
    return {
      role,
      parts: [...images.map((p): Part => (p.mediaType === 'image/gif' ? { text: `(A GIF${p.name ? ` named ${p.name}` : ''} was attached. This model cannot read GIF images.)` } : { inlineData: { mimeType: p.mediaType, data: p.data } })), ...words],
    };
  });
}

export function geminiTools(tools: ClientTool[]): unknown[] {
  return [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: { ...t.inputSchema, type: 'object' } })) }];
}

const usageOf = (meta: Chunk['usageMetadata']) => ({ inputTokens: meta?.promptTokenCount ?? 0, outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0) });

/**
 * Google's Gemini models, through generateContent with an API key. Between rounds of tools the model's parts go
 * back exactly as they came, because each carries a signature the next request is checked against.
 * It does not search the web: a reply that reads the web is given to Claude before it gets here.
 */
export function createGeminiProvider(opts: { apiKey: string; baseUrl?: string; fetchFn?: typeof fetch }): Provider {
  const base = (opts.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const send = async (path: string, body: unknown, signal?: AbortSignal): Promise<Response> => {
    let res: Response;
    try {
      // The key goes in a header, never in the address, so it cannot end up in a log of addresses.
      res = await (opts.fetchFn ?? fetch)(`${base}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey }, body: JSON.stringify(body), signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ProviderError(statusMessage('Google', 'GEMINI_API_KEY', 0));
    }
    // Google answers a bad key with 400 or 403, not 401.
    if (!res.ok) throw new ProviderError(res.status === 400 ? 'Google rejected the request (400). Check GEMINI_API_KEY and the model chosen.' : statusMessage('Google', 'GEMINI_API_KEY', res.status), res.status);
    return res;
  };

  return {
    name: 'google',

    async stream(req: StreamRequest): Promise<StreamResult> {
      const tools = req.tools?.length && req.onTool ? geminiTools(req.tools) : undefined;
      const contents = toGeminiContents(req.messages);
      const usage = { inputTokens: 0, outputTokens: 0 };
      const maxRounds = Math.max(1, req.maxToolRounds ?? MAX_TOOL_ROUNDS);
      let text = '';
      let gap = false;
      let rounds = 0;
      let stopped = false;
      let toolsSpent = false;
      let refused = false;
      let finish = '';
      let model = req.model;
      for (;;) {
        const res = await send(
          `models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`,
          { systemInstruction: { parts: [{ text: req.system }] }, contents, generationConfig: { thinkingConfig: { thinkingLevel: geminiLevel(req.effort) } }, ...(tools ? { tools } : {}) },
          req.signal,
        );
        if (!res.body) throw new ProviderError('Google returned an empty answer.');
        const parts: Part[] = [];
        let meta: Chunk['usageMetadata'];
        finish = '';
        for await (const raw of sseJson(res.body)) {
          const chunk = raw as Chunk;
          if (chunk.promptFeedback?.blockReason) refused = true;
          if (chunk.usageMetadata) meta = chunk.usageMetadata;
          if (chunk.modelVersion) model = chunk.modelVersion;
          const candidate = chunk.candidates?.[0];
          if (candidate?.finishReason) finish = candidate.finishReason;
          for (const part of candidate?.content?.parts ?? []) {
            // Kept as it came, empty ones too: a signature can ride on a part with no words.
            parts.push(part);
            if (typeof part.text === 'string' && part.text && !part.thought) {
              const out = gap && text ? `\n\n${part.text}` : part.text;
              gap = false;
              text += out;
              req.onText(out);
            }
          }
        }
        const used = usageOf(meta);
        usage.inputTokens += used.inputTokens;
        usage.outputTokens += used.outputTokens;
        if (WITHHELD.has(finish)) refused = true;
        const calls = parts.filter((p) => p.functionCall?.name);
        if (!calls.length || !req.onTool || rounds > maxRounds) break;
        const answers: Part[] = [];
        for (const part of calls) {
          const call = part.functionCall!;
          const answer: ToolAnswer = rounds >= maxRounds ? { text: 'Not run: you have used all the tool calls allowed in one reply. Answer with what you have.', isError: true } : await req.onTool({ name: call.name!, input: call.args ?? {} });
          if (rounds >= maxRounds) toolsSpent = true;
          if (answer.stop) stopped = true;
          answers.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: answer.isError ? { error: answer.text } : { result: answer.text } } });
        }
        if (stopped) break;
        // Her whole turn first, untouched, then every answer in one turn, in the order she asked.
        contents.push({ role: 'model', parts }, { role: 'user', parts: answers });
        rounds++;
        gap = true;
      }
      return { text, model, usage, refused, truncated: finish === 'MAX_TOKENS', stopped, toolsSpent };
    },

    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      const res = await send(`models/${encodeURIComponent(req.model)}:generateContent`, {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        generationConfig: { thinkingConfig: { thinkingLevel: geminiLevel(req.effort) }, responseMimeType: 'application/json', responseJsonSchema: z.toJSONSchema(req.schema, { target: 'draft-7' }) },
      });
      const body = (await res.json()) as Chunk;
      const said = (body.candidates?.[0]?.content?.parts ?? []).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
      let value: T | null = null;
      try {
        // Gemini ignores some schema rules, so the answer is checked here.
        const parsed = req.schema.safeParse(JSON.parse(said));
        if (parsed.success) value = parsed.data;
      } catch {
        // Not JSON: treated as no answer, as a refusal is.
      }
      return { value, model: body.modelVersion || req.model, usage: usageOf(body.usageMetadata) };
    },
  };
}
