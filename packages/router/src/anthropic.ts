import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { ProviderError, type ChatTurn, type ClientTool, type ToolAnswer, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult, type WebRequest, type WebSource, type WebUse } from './provider.ts';

// Models whose safety classifiers can decline a request and that support server-side fallback.
// With `fallbacks: "default"` the API re-runs a declined request on another model inside the same call.
const SERVER_FALLBACK = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** How many times a paused turn is picked up again before giving the owner what there is. */
const MAX_RESUMES = 3;
/** How many times she may go back to the caller's tools in one reply before she has to answer. */
export const MAX_TOOL_ROUNDS = 8;

/**
 * Anthropic runs both tools on its side: this server never fetches a page itself, so a web page cannot reach
 * anything on the server's own network. The plain versions are used on purpose: each search and each page read is
 * a direct, visible call, so the ledger can list every query and address. Pages can only be read if their address
 * came from the owner's message or from a search result, never one the model made up.
 */
export function webTools(web: WebRequest): Anthropic.ToolUnion[] {
  const blocked = web.blockedDomains?.length ? { blocked_domains: web.blockedDomains } : {};
  return [
    { type: 'web_search_20250305', name: 'web_search', max_uses: web.maxUses, ...blocked },
    { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: web.maxUses, max_content_tokens: 20000, citations: { enabled: true }, ...blocked },
  ];
}

/**
 * The caller's own tools in the shape the API wants. The last one carries a cache mark: the list is the same from
 * one message to the next, so after the first message it is read from the cache at a fraction of the price.
 */
export function clientTools(tools: ClientTool[]): Anthropic.ToolUnion[] {
  return tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: { ...t.inputSchema, type: 'object' as const },
    ...(i === tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

/**
 * The conversation in the shape the API wants. A turn with images becomes a list of blocks, each image as base64;
 * a turn without stays a plain string.
 */
export function toMessageParams(turns: ChatTurn[]): Anthropic.MessageParam[] {
  return turns.map((t) => ({
    role: t.role,
    content:
      typeof t.content === 'string'
        ? t.content
        : t.content.map((p): Anthropic.ContentBlockParam => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } })),
  }));
}

/** The pages an answer rests on: the ones it cites first, then any it read in full. Each address once. */
export function sourcesOf(content: unknown[]): WebSource[] {
  const seen = new Map<string, WebSource>();
  const add = (url: unknown, title: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.set(url, { url, title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : url });
  };
  type Block = { type?: string; citations?: { type?: string; url?: unknown; title?: unknown }[] | null; content?: { type?: string; url?: unknown; content?: { title?: unknown } } };
  for (const block of content as Block[]) {
    if (block.type === 'text') for (const c of block.citations ?? []) if (c.type === 'web_search_result_location') add(c.url, c.title);
  }
  for (const block of content as Block[]) {
    if (block.type === 'web_fetch_tool_result' && block.content?.type === 'web_fetch_result') add(block.content.url, block.content.content?.title);
  }
  return [...seen.values()].slice(0, 20);
}

export function createAnthropicProvider(opts: { apiKey?: string } = {}): Provider {
  // With no explicit key the SDK resolves credentials from the environment (ANTHROPIC_API_KEY and friends).
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});

  return {
    name: 'anthropic',

    async stream(req: StreamRequest): Promise<StreamResult> {
      const own = req.tools?.length && req.onTool ? clientTools(req.tools) : [];
      const all = [...own, ...(req.web ? webTools(req.web) : [])];
      const tools = all.length ? all : undefined;
      const web: WebUse | undefined = req.web ? { searches: 0, fetches: 0, queries: [], fetched: [], sources: [] } : undefined;
      const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
      // The text is built from what was streamed, so the stored reply is exactly what the owner watched arrive.
      let text = '';
      let gap = false;
      const onText = (delta: string) => {
        const out = gap && text ? `\n\n${delta}` : delta;
        gap = false;
        text += out;
        req.onText(out);
      };
      // A search or page read is announced when the model has finished asking for it, just before it runs.
      const onBlock = (block: { type: string; name?: string; input?: unknown }) => {
        if (block.type !== 'server_tool_use') return;
        gap = true;
        const input = (block.input ?? {}) as { query?: unknown; url?: unknown };
        if (block.name === 'web_search' && typeof input.query === 'string') {
          web?.queries.push(input.query);
          req.onWeb?.({ kind: 'search', text: input.query });
        } else if (block.name === 'web_fetch' && typeof input.url === 'string') {
          web?.fetched.push(input.url);
          req.onWeb?.({ kind: 'fetch', text: input.url });
        }
      };

      // The conversation as it grows: each round of her own tools adds what she asked for and what came back.
      const convo: Anthropic.MessageParam[] = toMessageParams(req.messages);
      // What she has said in a turn that paused, to be handed back so the server carries on where it stopped.
      let partial: unknown[] = [];
      const said: unknown[] = [];
      let resumes = 0;
      let rounds = 0;
      let stopped = false;
      let toolsSpent = false;
      const maxRounds = Math.max(1, req.maxToolRounds ?? MAX_TOOL_ROUNDS);
      let final: { content: unknown[]; model: string; stop_reason: string | null; usage: { input_tokens: number; output_tokens: number; server_tool_use?: { web_search_requests: number; web_fetch_requests: number } | null } };
      for (;;) {
        const messages = partial.length ? [...convo, { role: 'assistant' as const, content: partial as Anthropic.ContentBlockParam[] }] : convo;
        const base = {
          model: req.model,
          // Streaming, so a generous ceiling is safe; thinking is adaptive by default on these models.
          max_tokens: 64000,
          system: req.system,
          messages,
          output_config: { effort: req.effort },
          ...(tools ? { tools } : {}),
        };
        final = SERVER_FALLBACK.has(req.model)
          ? await client.beta.messages
              .stream({ ...base, betas: [FALLBACK_BETA], fallbacks: 'default' } as Parameters<typeof client.beta.messages.stream>[0], { signal: req.signal })
              .on('text', onText)
              .on('contentBlock', onBlock)
              .finalMessage()
          : await client.messages.stream(base, { signal: req.signal }).on('text', onText).on('contentBlock', onBlock).finalMessage();
        usage.inputTokens += final.usage.input_tokens;
        usage.outputTokens += final.usage.output_tokens;
        if (web) {
          web.searches += final.usage.server_tool_use?.web_search_requests ?? 0;
          web.fetches += final.usage.server_tool_use?.web_fetch_requests ?? 0;
        }
        said.push(...final.content);
        // A long run of searches can pause; sending back what she has so far lets the server carry on where it stopped.
        if (final.stop_reason === 'pause_turn' && resumes < MAX_RESUMES) {
          partial.push(...final.content);
          resumes++;
          continue;
        }
        // She asked for one of the caller's tools: run each, hand back the answers, and let her go on.
        if (final.stop_reason === 'tool_use' && req.onTool && rounds <= maxRounds) {
          const turn = [...partial, ...final.content];
          partial = [];
          const answers: Anthropic.ToolResultBlockParam[] = [];
          for (const block of final.content as { type?: string; id?: string; name?: string; input?: unknown }[]) {
            if (block.type !== 'tool_use' || !block.id || !block.name) continue;
            // Past the limit nothing more is run; she is told so and gets one last turn to answer with what she has.
            const answer: ToolAnswer = rounds >= maxRounds ? { text: 'Not run: you have used all the tool calls allowed in one reply. Answer with what you have.', isError: true } : await req.onTool({ name: block.name, input: block.input ?? {} });
            if (rounds >= maxRounds) toolsSpent = true;
            if (answer.stop) stopped = true;
            answers.push({ type: 'tool_result', tool_use_id: block.id, content: answer.text, ...(answer.isError ? { is_error: true } : {}) });
          }
          // A tool ended the call: the caller takes it from here.
          if (stopped) break;
          convo.push({ role: 'assistant', content: turn as Anthropic.ContentBlockParam[] }, { role: 'user', content: answers });
          rounds++;
          gap = true;
          continue;
        }
        break;
      }

      if (web) {
        web.sources = sourcesOf(said);
        usage.webSearches = web.searches;
      }
      return {
        text,
        model: final.model,
        usage,
        refused: final.stop_reason === 'refusal',
        truncated: final.stop_reason === 'max_tokens',
        stopped,
        toolsSpent,
        web,
      };
    },

    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      const response = await client.messages.parse({
        model: req.model,
        max_tokens: 16000,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        output_config: { effort: req.effort, format: zodOutputFormat(req.schema) },
      });
      return {
        value: response.stop_reason === 'refusal' ? null : ((response.parsed_output as T | null) ?? null),
        model: response.model,
        usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
      };
    },
  };
}

/** Turns SDK errors into a short message that is safe to show the owner. */
export function describeProviderError(err: unknown): string {
  if (err instanceof ProviderError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This Anthropic API key is not allowed to use that model.';
  if (err instanceof Anthropic.NotFoundError) return 'The model was not found. Check the MODEL_* settings.';
  if (err instanceof Anthropic.RateLimitError) return 'Anthropic is rate-limiting requests right now. Try again in a moment.';
  if (err instanceof Anthropic.BadRequestError) return `Anthropic rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic. Check the server\'s internet connection.';
  if (err instanceof Anthropic.APIError) return `Anthropic returned an error (${err.status ?? 'unknown'}).`;
  return 'The model call failed.';
}
