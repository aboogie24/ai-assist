import type { z } from 'zod';
import type { Effort, Usage } from './policy.ts';

/** The image types the Claude API accepts. Anything else never becomes an image part. */
export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

export interface TextPart {
  type: 'text';
  text: string;
}
/** One picture, as its bytes. The caller has already checked the type and size against the provider's limits. */
export interface ImagePart {
  type: 'image';
  mediaType: ImageMediaType;
  /** Base64, no line breaks. */
  data: string;
  /** The file's name, for logs and the mock. The model is told the name in the text beside it. */
  name?: string;
  width?: number;
  height?: number;
}
export type ChatPart = TextPart | ImagePart;

export interface ChatTurn {
  role: 'user' | 'assistant';
  /** Plain text, or a list of parts when the turn carries images. */
  content: string | ChatPart[];
}

/** The words of a turn, without its images. */
export function turnText(turn: ChatTurn | undefined): string {
  if (!turn) return '';
  if (typeof turn.content === 'string') return turn.content;
  return turn.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
}
export function turnImages(turn: ChatTurn | undefined): ImagePart[] {
  return turn && typeof turn.content !== 'string' ? turn.content.filter((p) => p.type === 'image') : [];
}

/**
 * Roughly what one image costs in input tokens: one per 28x28 patch, after the API shrinks anything over its
 * limits (2,576 px on the long edge and 4,784 tokens on current models). An estimate: the real count comes back
 * in the provider's usage and that is what the ledger records. Unknown size is priced at the ceiling.
 */
export const MAX_IMAGE_TOKENS = 4784;
export function estimateImageTokens(width?: number, height?: number): number {
  if (!width || !height) return MAX_IMAGE_TOKENS;
  const scale = Math.min(1, 2576 / Math.max(width, height));
  const patches = Math.ceil((width * scale) / 28) * Math.ceil((height * scale) / 28);
  return Math.min(MAX_IMAGE_TOKENS, Math.max(1, patches));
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
  /** Ends the call after this round of tools, without another turn from the model. The caller carries on some other way. */
  stop?: boolean;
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
  /** How many rounds of the caller's tools she may take before she must answer. Left out: the usual few. */
  maxToolRounds?: number;
}

export interface StreamResult {
  text: string;
  /** The model that actually answered (can differ from the request if the provider fell back). */
  model: string;
  /** The vendor that answered, when the provider is several vendors behind one door. */
  provider?: string;
  usage: Usage;
  /** True when the provider declined to answer. */
  refused: boolean;
  truncated: boolean;
  /** True when a tool answer ended the call (see ToolAnswer.stop). */
  stopped?: boolean;
  /** True when she used every round of tools she was allowed and had to answer with what she had. */
  toolsSpent?: boolean;
  /** Set when the call was allowed to use the web, even if it did not. */
  web?: WebUse;
}

export interface JsonRequest<T> {
  /** What the call is for. Providers do not need it; the mock uses it to pick a canned answer. */
  purpose: 'classify' | 'extract' | 'entities' | 'nudge' | 'tidy' | 'learn';
  model: string;
  effort: Effort;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
}

export interface JsonResult<T> {
  value: T | null;
  model: string;
  provider?: string;
  usage: Usage;
}

/**
 * A failure whose message is already safe to show the owner: it names the vendor and what to check, and never
 * repeats what the vendor's server said.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** One model vendor: Claude, OpenAI or Gemini. A local model plugs in here later. */
export interface Provider {
  name: string;
  stream(req: StreamRequest): Promise<StreamResult>;
  json<T>(req: JsonRequest<T>): Promise<JsonResult<T>>;
}
