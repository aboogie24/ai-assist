import type { z } from 'zod';
import type { Effort, Usage } from './policy.ts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface StreamRequest {
  model: string;
  effort: Effort;
  system: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
  onText: (delta: string) => void;
}

export interface StreamResult {
  text: string;
  /** The model that actually answered (can differ from the request if the provider fell back). */
  model: string;
  usage: Usage;
  /** True when the provider declined to answer. */
  refused: boolean;
  truncated: boolean;
}

export interface JsonRequest<T> {
  /** What the call is for. Providers do not need it; the mock uses it to pick a canned answer. */
  purpose: 'classify' | 'extract' | 'entities' | 'nudge';
  model: string;
  effort: Effort;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
}

export interface JsonResult<T> {
  value: T | null;
  model: string;
  usage: Usage;
}

/** One model vendor. Claude today; OpenAI, Gemini and a local model plug in here later. */
export interface Provider {
  name: string;
  stream(req: StreamRequest): Promise<StreamResult>;
  json<T>(req: JsonRequest<T>): Promise<JsonResult<T>>;
}
