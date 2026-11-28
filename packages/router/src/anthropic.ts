import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { JsonRequest, JsonResult, Provider, StreamRequest, StreamResult } from './provider.ts';

// Models whose safety classifiers can decline a request and that support server-side fallback.
// With `fallbacks: "default"` the API re-runs a declined request on another model inside the same call.
const SERVER_FALLBACK = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export function createAnthropicProvider(opts: { apiKey?: string } = {}): Provider {
  // With no explicit key the SDK resolves credentials from the environment (ANTHROPIC_API_KEY and friends).
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});

  return {
    name: 'anthropic',

    async stream(req: StreamRequest): Promise<StreamResult> {
      const base = {
        model: req.model,
        // Streaming, so a generous ceiling is safe; thinking is adaptive by default on these models.
        max_tokens: 64000,
        system: req.system,
        messages: req.messages,
        output_config: { effort: req.effort },
      };
      const onText = (delta: string) => req.onText(delta);
      const final = SERVER_FALLBACK.has(req.model)
        ? await client.beta.messages
            .stream({ ...base, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal: req.signal })
            .on('text', onText)
            .finalMessage()
        : await client.messages.stream(base, { signal: req.signal }).on('text', onText).finalMessage();

      let text = '';
      for (const block of final.content) {
        if (block.type === 'text') text += block.text;
      }
      return {
        text,
        model: final.model,
        usage: { inputTokens: final.usage.input_tokens, outputTokens: final.usage.output_tokens },
        refused: final.stop_reason === 'refusal',
        truncated: final.stop_reason === 'max_tokens',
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
  if (err instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This Anthropic API key is not allowed to use that model.';
  if (err instanceof Anthropic.NotFoundError) return 'The model was not found. Check the MODEL_* settings.';
  if (err instanceof Anthropic.RateLimitError) return 'Anthropic is rate-limiting requests right now. Try again in a moment.';
  if (err instanceof Anthropic.BadRequestError) return `Anthropic rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic. Check the server\'s internet connection.';
  if (err instanceof Anthropic.APIError) return `Anthropic returned an error (${err.status ?? 'unknown'}).`;
  return 'The model call failed.';
}
