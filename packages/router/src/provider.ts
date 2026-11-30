import type { z } from 'zod';
import type { Effort, Usage } from './policy.ts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** Lets the model search the web and read pages for this one call. Absent: it cannot reach the internet at all. */
export interface WebRequest {
  /** The most searches, and separately the most pages read, in one reply. */
  maxUses: number;
  /** Sites never searched or read. */
  blockedDomains?: string[];
}

export interface WebSource {
  url: string;
  title: string;
}

/** What actually left for the web during a call: kept so the owner can see every query and address. */
export interface WebUse {
  searches: number;
  fetches: number;
  /** The search queries, as sent. */
  queries: string[];
  /** The addresses of pages that were read. */
  fetched: string[];
  /** Pages the answer cites or read. */
  sources: WebSource[];
}

/** A tool the server itself runs when the model asks for it (an MCP server's tool, say). */
export interface ClientTool {
  name: string;
  description: string;
  /** JSON Schema for the input. */
  inputSchema: Record<string, unknown>;
}
export interface ToolAnswer {
  text: string;
  isError?: boolean;
}

export interface StreamRequest {
  model: string;
  effort: Effort;
  system: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
  onText: (delta: string) => void;
  web?: WebRequest;
  /** Called as each search or page read starts, so the owner can watch. */
  onWeb?: (step: { kind: 'search' | 'fetch'; text: string }) => void;
  /** Tools run by the caller. Absent: she can call nothing. */
  tools?: ClientTool[];
  /** Runs one tool call and returns what to tell the model. It decides what is allowed; it must not throw. */
  onTool?: (call: { name: string; input: unknown }) => Promise<ToolAnswer>;
}

export interface StreamResult {
  text: string;
  /** The model that actually answered (can differ from the request if the provider fell back). */
  model: string;
  usage: Usage;
  /** True when the provider declined to answer. */
  refused: boolean;
  truncated: boolean;
  /** Set when the call was allowed to use the web, even if it did not. */
  web?: WebUse;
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
