import { and, eq, isNull, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db/index.ts';
import { embeddings, facts, items, users } from './db/schema.ts';
import { factDoc, itemDoc, MEANING_WEIGHT, MIN_SIMILARITY, toSql, type Embedder } from './embed.ts';
import type { Ctx } from './http.ts';
import { logCall, monthSpendUsd } from './store.ts';

const TICK_MS = 60_000;
/** Texts sent in one request, and requests in one tick: a first run over a big vault takes a few minutes, not one burst. */
const BATCH = 64;
const BATCHES_PER_TICK = 4;

/**
 * What is close in meaning to a message: normal memories (as a score to add when ranking) and normal items (as ids,
 * closest first). The message itself is sent to the embeddings service to do this. Never throws: on any failure
 * it returns nothing and recall falls back to keywords.
 */
export async function closeInMeaning(db: Db, embedder: Embedder, userId: string, message: string, itemLimit: number, log: (err: unknown) => void): Promise<{ boost: Map<string, number>; itemIds: string[] }> {
  const none = { boost: new Map<string, number>(), itemIds: [] };
  const text = message.trim();
  if (text.length < 8) return none;
  try {
    // A reply should not wait long for this.
    const made = await embedder.embed([text], AbortSignal.timeout(4000));
    const q = toSql(made.vectors[0]!);
    await logCall(db, { userId, purpose: 'embed', provider: embedder.name, model: embedder.model, taskClass: null, usage: { inputTokens: made.tokens, outputTokens: 0 } });
    const near = (kind: 'fact' | 'item', limit: number) =>
      db
        .select({ id: embeddings.targetId, sim: dsql<number>`1 - (${embeddings.embedding} <=> ${q}::vector)` })
        .from(embeddings)
        .where(and(eq(embeddings.userId, userId), eq(embeddings.targetKind, kind), eq(embeddings.model, embedder.model)))
        .orderBy(dsql`${embeddings.embedding} <=> ${q}::vector`)
        .limit(limit);
    const closeFacts = (await near('fact', 40)).filter((r) => Number(r.sim) >= MIN_SIMILARITY);
    const closeItems = (await near('item', itemLimit)).filter((r) => Number(r.sim) >= MIN_SIMILARITY);
    return { boost: new Map(closeFacts.map((r) => [r.id, Number(r.sim) * MEANING_WEIGHT])), itemIds: closeItems.map((r) => r.id) };
  } catch (err) {
    log(err);
    return none;
  }
}

/**
 * Keeps the vectors in step with memory. Every minute it removes vectors for anything that is now private, forgotten
 * or gone, and makes them for normal memories and items that are new or changed. Private ones are never sent.
 */
export function embedRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const embedder = ctx.embedder;
  let running = false;

  const pendingFacts = (userId: string) =>
    db
      .select({ id: facts.id, subject: facts.subject, text: facts.text })
      .from(facts)
      .leftJoin(embeddings, and(eq(embeddings.targetKind, 'fact'), eq(embeddings.targetId, facts.id)))
      .where(and(eq(facts.userId, userId), isNull(facts.deletedAt), eq(facts.sensitivity, 'normal'), dsql`(${embeddings.targetId} is null or ${embeddings.embeddedAt} < ${facts.updatedAt} or ${embeddings.model} <> ${embedder?.model ?? ''})`))
      .limit(BATCH);
  const pendingItems = (userId: string) =>
    db
      .select({ id: items.id, title: items.title, place: items.place, text: items.text })
      .from(items)
      .leftJoin(embeddings, and(eq(embeddings.targetKind, 'item'), eq(embeddings.targetId, items.id)))
      .where(and(eq(items.userId, userId), eq(items.sensitivity, 'normal'), dsql`(${embeddings.targetId} is null or ${embeddings.embeddedAt} < ${items.sourceUpdatedAt} or ${embeddings.model} <> ${embedder?.model ?? ''})`))
      .limit(BATCH);

  /** Vectors whose memory or item is now private, forgotten or gone: the text is not to be searched this way any more. */
  async function prune(userId: string) {
    await db.execute(dsql`delete from embeddings e where e.user_id = ${userId} and e.target_kind = 'fact' and not exists (select 1 from facts f where f.id = e.target_id and f.deleted_at is null and f.sensitivity = 'normal')`);
    await db.execute(dsql`delete from embeddings e where e.user_id = ${userId} and e.target_kind = 'item' and not exists (select 1 from items i where i.id = e.target_id and i.sensitivity = 'normal')`);
  }

  async function store(userId: string, kind: 'fact' | 'item', docs: { id: string; doc: string }[]) {
    if (!embedder || docs.length === 0) return;
    const made = await embedder.embed(docs.map((d) => d.doc));
    await logCall(db, { userId, purpose: 'embed', provider: embedder.name, model: embedder.model, taskClass: null, usage: { inputTokens: made.tokens, outputTokens: 0 }, factIds: kind === 'fact' ? docs.map((d) => d.id) : [], itemsSent: kind === 'item' ? docs.length : 0 });
    const now = new Date();
    await db
      .insert(embeddings)
      .values(docs.map((d, i) => ({ targetKind: kind, targetId: d.id, userId, model: embedder.model, embedding: made.vectors[i]!, embeddedAt: now })))
      .onConflictDoUpdate({ target: [embeddings.targetKind, embeddings.targetId], set: { embedding: dsql`excluded.embedding`, model: dsql`excluded.model`, embeddedAt: dsql`excluded.embedded_at` } });
  }

  async function tick() {
    if (!embedder || running) return;
    running = true;
    try {
      for (const owner of await db.select({ id: users.id }).from(users)) {
        await prune(owner.id);
        if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, owner.id)) >= env.monthlyBudgetUsd) continue;
        for (let n = 0; n < BATCHES_PER_TICK; n += 1) {
          const f = await pendingFacts(owner.id);
          const i = f.length < BATCH ? await pendingItems(owner.id) : [];
          if (f.length + i.length === 0) break;
          await store(owner.id, 'fact', f.map((x) => ({ id: x.id, doc: factDoc(x) })));
          await store(owner.id, 'item', i.map((x) => ({ id: x.id, doc: itemDoc(x) })));
        }
      }
    } catch (err) {
      app.log.warn({ err }, 'making embeddings failed; search stays by keyword for what is missing');
    } finally {
      running = false;
    }
  }

  // Whether search by meaning is on, and how far along it is.
  app.get('/embeddings', async (req) => {
    const user = await ctx.requireUser(req);
    if (!embedder) return { provider: null, model: null, embedded: 0, pending: 0 };
    const [done] = await db.select({ n: dsql<number>`count(*)` }).from(embeddings).where(and(eq(embeddings.userId, user.id), eq(embeddings.model, embedder.model)));
    const [normalFacts] = await db.select({ n: dsql<number>`count(*)` }).from(facts).where(and(eq(facts.userId, user.id), isNull(facts.deletedAt), eq(facts.sensitivity, 'normal')));
    const [normalItems] = await db.select({ n: dsql<number>`count(*)` }).from(items).where(and(eq(items.userId, user.id), eq(items.sensitivity, 'normal')));
    const embedded = Number(done?.n ?? 0);
    return { provider: embedder.name, model: embedder.model, embedded, pending: Math.max(0, Number(normalFacts?.n ?? 0) + Number(normalItems?.n ?? 0) - embedded) };
  });

  // Testing and impatience: do a round now instead of waiting for the minute.
  app.post('/embeddings/run', async (req) => {
    await ctx.requireUser(req);
    await tick();
    return { ok: true };
  });

  if (!embedder) return;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
