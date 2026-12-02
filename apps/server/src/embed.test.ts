import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMockEmbedder, createOpenAiEmbedder, DIMENSIONS, EMBED_CHARS, factDoc, fuse, itemDoc, MEANING_WEIGHT, MIN_SIMILARITY, pickEmbedder, toSql } from './embed.ts';
import { selectFacts } from './memory.ts';

const cosine = (a: number[], b: number[]) => a.reduce((n, x, i) => n + x * b[i]!, 0);

test('fuse puts what both rankings agree on first, and keeps what only one found', () => {
  assert.deepEqual(fuse(['a', 'b', 'c'], ['c', 'a', 'd']), ['a', 'c', 'b', 'd']);
  assert.deepEqual(fuse(['a', 'b'], []), ['a', 'b']);
  assert.deepEqual(fuse([], []), []);
});

test('the mock embedder puts texts about the same thing closer than unrelated ones', async () => {
  const { vectors } = await createMockEmbedder().embed(['My car is at the garage for its MOT', 'The mechanic says the engine needs work', 'Prefers oat milk in coffee']);
  assert.equal(vectors[0]!.length, DIMENSIONS);
  assert.ok(cosine(vectors[0]!, vectors[1]!) > MIN_SIMILARITY);
  assert.ok(cosine(vectors[0]!, vectors[2]!) < MIN_SIMILARITY);
});

test('the OpenAI embedder sends the model, the fixed width and trimmed texts, and reads vectors back in order', async () => {
  let sent: { url: string; auth: string; body: { model: string; input: string[]; dimensions: number } } | null = null;
  const vec = (x: number) => new Array<number>(DIMENSIONS).fill(x);
  const fetchFn = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    sent = { url, auth: init.headers.authorization!, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ data: [{ index: 1, embedding: vec(2) }, { index: 0, embedding: vec(1) }], usage: { total_tokens: 7 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const out = await createOpenAiEmbedder({ apiKey: 'test-key', model: 'text-embedding-3-small', fetchFn }).embed(['first', 'x'.repeat(EMBED_CHARS + 500)]);
  assert.equal(sent!.url, 'https://api.openai.com/v1/embeddings');
  assert.equal(sent!.auth, 'Bearer test-key');
  assert.equal(sent!.body.model, 'text-embedding-3-small');
  assert.equal(sent!.body.dimensions, DIMENSIONS);
  assert.equal(sent!.body.input[1]!.length, EMBED_CHARS);
  assert.deepEqual([out.vectors[0]![0], out.vectors[1]![0], out.tokens], [1, 2, 7]);
});

test('the OpenAI embedder fails loudly on an error or a wrong shape, without repeating what the service said', async () => {
  const bad = (async () => new Response('{"error":{"message":"your text was: secret"}}', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(createOpenAiEmbedder({ apiKey: 'k', model: 'm', fetchFn: bad }).embed(['a']), (err: Error) => /401/.test(err.message) && !/secret/.test(err.message));
  const short = (async () => new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }), { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(createOpenAiEmbedder({ apiKey: 'k', model: 'm', fetchFn: short }).embed(['a']), /unexpected/);
});

test('pickEmbedder is off without a key, so recall stays by keyword', () => {
  const base = { embeddingsModel: 'text-embedding-3-small', openAiBaseUrl: '' };
  assert.equal(pickEmbedder({ ...base, embeddingsProvider: 'openai', openAiKey: '' }), null);
  assert.equal(pickEmbedder({ ...base, embeddingsProvider: 'off', openAiKey: 'k' }), null);
  assert.equal(pickEmbedder({ ...base, embeddingsProvider: 'openai', openAiKey: 'k' })?.name, 'openai');
  assert.equal(pickEmbedder({ ...base, embeddingsProvider: 'mock', openAiKey: '' })?.name, 'mock');
});

test('what is embedded: the subject unless it is the owner, and never more than the limit', () => {
  assert.equal(factDoc({ subject: 'You', text: 'Prefers deep work before noon' }), 'Prefers deep work before noon');
  assert.equal(factDoc({ subject: 'Home lab', text: 'Runs on three nodes' }), 'Home lab: Runs on three nodes');
  assert.equal(itemDoc({ title: 'Offsite', place: '', text: 'x'.repeat(5000) }).length, EMBED_CHARS);
  assert.equal(toSql([1, 0.5, Number.NaN]), '[1,0.5,0]');
});

test('closeness in meaning lifts a normal memory that shares no words, and never touches a private one', () => {
  const at = (day: number) => new Date(2026, 0, day);
  const all = [
    { id: 'car', subject: 'You', text: 'The Volvo is booked in at the garage on Friday', sensitivity: 'normal' as const, updatedAt: at(1) },
    { id: 'milk', subject: 'You', text: 'Likes oat milk', sensitivity: 'normal' as const, updatedAt: at(9) },
    { id: 'priv', subject: 'Dana', text: 'Dana is selling her vehicle', sensitivity: 'private' as const, updatedAt: at(5) },
  ];
  const message = 'anything about my vehicle this week';
  // By keyword alone the newer memory comes first.
  assert.deepEqual(selectFacts(all, 'anything this week', false, 1).send.map((f) => f.id), ['milk']);
  const boost = new Map([['car', 0.6 * MEANING_WEIGHT], ['priv', 0.9 * MEANING_WEIGHT]]);
  const picked = selectFacts(all, message, false, 1, new Set(), boost);
  assert.deepEqual(picked.send.map((f) => f.id), ['car']);
  // The private one is held back because it shares a word; a boost alone would never make it a candidate.
  assert.deepEqual(picked.withheld.map((f) => f.id), ['priv']);
  assert.deepEqual(selectFacts(all, 'anything this week', false, 1, new Set(), boost).withheld, []);
});
