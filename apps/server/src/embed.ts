import { tokens } from './memory.ts';

// Search by meaning. An embedding turns a text into a list of numbers so that texts about the same thing sit close
// together, whatever words they use. Making one means sending the text to an embeddings service, so only normal
// memories and normal items are ever embedded; private ones are found by keyword and entity links alone.

/** Fixed, because it is the width of the database column. Both OpenAI text-embedding-3 models can produce it. */
export const DIMENSIONS = 1536;
/** Characters of one text that are sent. Enough to say what a note or an email is about. */
export const EMBED_CHARS = 2000;

export interface Embedder {
  name: string;
  model: string;
  /** One vector per text, in order. Throws if the service fails; callers fall back to keyword search. */
  embed(texts: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; tokens: number }>;
}

export function createOpenAiEmbedder(input: { apiKey: string; model: string; baseUrl?: string; fetchFn?: typeof fetch }): Embedder {
  const call = input.fetchFn ?? fetch;
  const url = `${(input.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/embeddings`;
  return {
    name: 'openai',
    model: input.model,
    async embed(texts, signal) {
      if (texts.length === 0) return { vectors: [], tokens: 0 };
      const res = await call(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${input.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: input.model, input: texts.map((t) => t.slice(0, EMBED_CHARS) || ' '), dimensions: DIMENSIONS, encoding_format: 'float' }),
        signal: signal ?? AbortSignal.timeout(15_000),
      });
      // The body of a failure can echo what was sent, so only the status is kept.
      if (!res.ok) throw new Error(`The embeddings service answered ${res.status}.`);
      const body = (await res.json()) as { data?: { index: number; embedding: number[] }[]; usage?: { total_tokens?: number } };
      const rows = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
      if (rows.length !== texts.length || rows.some((r) => !Array.isArray(r.embedding) || r.embedding.length !== DIMENSIONS)) throw new Error('The embeddings service returned something unexpected.');
      return { vectors: rows.map((r) => r.embedding), tokens: body.usage?.total_tokens ?? 0 };
    },
  };
}

/**
 * A stand-in with no service behind it (EMBEDDINGS_PROVIDER=mock): each word lights up a few fixed positions, so
 * texts that share words, or words from the same small family below, come out close. Enough to test the plumbing.
 */
const FAMILIES = [
  ['car', 'vehicle', 'garage', 'mechanic', 'tyre', 'engine', 'mot'],
  ['doctor', 'physio', 'dentist', 'clinic', 'appointment', 'health'],
  ['holiday', 'trip', 'flight', 'travel', 'hotel', 'offsite'],
  ['money', 'budget', 'invoice', 'payment', 'cost', 'salary'],
];
export function createMockEmbedder(): Embedder {
  const spot = (word: string, salt: number) => {
    let h = 2166136261 ^ salt;
    for (let i = 0; i < word.length; i += 1) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
    return (h >>> 0) % DIMENSIONS;
  };
  return {
    name: 'mock',
    model: 'mock-embedding',
    async embed(texts) {
      const vectors = texts.map((text) => {
        const v = new Array<number>(DIMENSIONS).fill(0);
        for (const word of tokens(text)) {
          for (const salt of [1, 2, 3]) v[spot(word, salt)]! += 1;
          const family = FAMILIES.findIndex((f) => f.includes(word));
          if (family >= 0) for (const salt of [1, 2, 3]) v[spot(`family${family}`, salt)]! += 2;
        }
        const length = Math.sqrt(v.reduce((n, x) => n + x * x, 0)) || 1;
        return v.map((x) => x / length);
      });
      return { vectors, tokens: texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0) };
    },
  };
}

/** "openai" needs OPENAI_API_KEY. "mock" is for testing. Anything else, or no key: off, and recall stays keyword-only. */
export function pickEmbedder(env: { embeddingsProvider: string; openAiKey: string; embeddingsModel: string; openAiBaseUrl: string }): Embedder | null {
  if (env.embeddingsProvider === 'mock') return createMockEmbedder();
  if (env.embeddingsProvider === 'openai' && env.openAiKey) return createOpenAiEmbedder({ apiKey: env.openAiKey, model: env.embeddingsModel, baseUrl: env.openAiBaseUrl });
  return null;
}

/** How pgvector wants a vector written. */
export const toSql = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(',')}]`;

/** What is embedded for a memory and for an item. */
export const factDoc = (f: { subject: string; text: string }) => `${f.subject.trim().toLowerCase() === 'you' ? '' : `${f.subject}: `}${f.text}`.slice(0, EMBED_CHARS);
export const itemDoc = (i: { title: string; place: string; text: string }) => [i.title, i.place, i.text].filter(Boolean).join('\n').slice(0, EMBED_CHARS);

/**
 * Joins two rankings of the same kind of thing into one (reciprocal rank fusion): something near the top of either
 * list does well, and something in both does best. Used to mix keyword hits with hits by meaning.
 */
export function fuse(...lists: string[][]): string[] {
  const score = new Map<string, number>();
  for (const list of lists) list.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (60 + rank)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Closeness below this is noise: the texts are not about the same thing. Cosine similarity, 0 to 1. */
export const MIN_SIMILARITY = 0.3;
/** A memory as close as can be counts like this many shared words when memories are ranked. */
export const MEANING_WEIGHT = 4;
