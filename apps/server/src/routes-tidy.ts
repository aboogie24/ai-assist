import type { TidyPage, TidySuggestion } from '@ai-assist/core';
import { and, desc, eq, inArray, isNull, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { connectors, factHistory, facts, files, items, memorySuggestions, users } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { fromLearned, Learned, LEARN_SYSTEM, learnPrompt, type LearnSource } from './learn.ts';
import { finalSensitivity, redact } from './memory.ts';
import { localTime } from './proactive.ts';
import { activeFacts, logCall, monthSpendUsd } from './store.ts';
import { candidateGroups, fromVerdicts, modelMayRead, ruleMerge, Tidied, TIDY_SYSTEM, tidyPrompt, type Proposal } from './tidy.ts';

const TICK_MS = 10 * 60_000;
/** Looked over after this hour where the owner is, once a day. */
const AFTER_HOUR = 3;
/** New suggestions from one look. Past this it stops being a tidy-up and becomes a chore. */
const MAX_NEW = 10;
/** Sets shown to the model in one look. */
const MAX_FOR_MODEL = 12;
const UNDO_MS = 86_400_000;
/** New or changed items read for memories in one night, across every source the owner switched this on for. */
const LEARN_ITEMS = 12;

type Row = typeof memorySuggestions.$inferSelect;

/**
 * Tidying memory. Once a night the server looks for memories that say the same thing, old ones that could be
 * said in fewer words, and pairs that disagree, and files each as a suggestion. Nothing is merged, rewritten or
 * forgotten until the owner accepts one, and an accepted one can be undone for a day.
 *
 * Private memories never go to a model for this: nobody is there at night to allow it. A set that holds one is
 * only ever suggested when its memories say the same thing in nearly the same words, which is settled here.
 */
export function tidyRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  let running = false;

  async function page(userId: string): Promise<TidyPage> {
    const rows = await db
      .select()
      .from(memorySuggestions)
      .where(and(eq(memorySuggestions.userId, userId), inArray(memorySuggestions.status, ['open', 'accepted'])))
      .orderBy(desc(memorySuggestions.createdAt));
    const ids = [...new Set(rows.flatMap((r) => r.factIds))];
    const known = ids.length ? await db.select().from(facts).where(and(eq(facts.userId, userId), inArray(facts.id, ids))) : [];
    const byId = new Map(known.map((f) => [f.id, f]));
    const shape = (r: Row): TidySuggestion => ({
      id: r.id,
      kind: r.kind,
      text: r.text,
      foundBy: r.foundBy,
      status: r.status === 'accepted' ? 'accepted' : 'open',
      subject: r.subject,
      sensitivity: r.sensitivity,
      source: r.source ?? null,
      quote: r.quote,
      facts: r.factIds.flatMap((id) => {
        const f = byId.get(id);
        return f ? [{ id: f.id, text: f.text, subject: f.subject, sensitivity: f.sensitivity, updatedAt: f.updatedAt.toISOString() }] : [];
      }),
    });
    const open: TidySuggestion[] = [];
    for (const r of rows.filter((x) => x.status === 'open')) {
      // A memory in the set was forgotten since: the suggestion no longer describes anything real.
      if (r.factIds.some((id) => !byId.get(id) || byId.get(id)!.deletedAt)) await db.delete(memorySuggestions).where(eq(memorySuggestions.id, r.id));
      else open.push(shape(r));
    }
    const recent = rows.filter((r) => r.status === 'accepted' && r.applied && r.decidedAt && Date.now() - r.decidedAt.getTime() < UNDO_MS).map(shape);
    const [owner] = await db.select({ lastTidyDay: users.lastTidyDay }).from(users).where(eq(users.id, userId)).limit(1);
    return { suggestions: open, recent, lastRun: owner?.lastTidyDay ?? null };
  }

  /** One look over memory. Returns how many suggestions it added. */
  async function look(userId: string): Promise<number> {
    const all = await activeFacts(db, userId);
    const decided = new Set((await db.select({ key: memorySuggestions.key }).from(memorySuggestions).where(eq(memorySuggestions.userId, userId))).map((r) => r.key));
    // A memory already in an open suggestion is left out, so two suggestions never fight over it.
    const busy = new Set((await db.select({ factIds: memorySuggestions.factIds }).from(memorySuggestions).where(and(eq(memorySuggestions.userId, userId), eq(memorySuggestions.status, 'open')))).flatMap((r) => r.factIds));
    const groups = candidateGroups(all.filter((f) => !busy.has(f.id)), new Date()).filter((g) => !decided.has(g.key));

    const found: (Proposal & { foundBy: 'rule' | 'model' })[] = [];
    const forModel = [];
    for (const g of groups) {
      const settled = ruleMerge(g);
      if (settled) found.push({ key: g.key, kind: 'merge', factIds: g.facts.map((f) => f.id), text: settled.text, open: true, foundBy: 'rule' });
      else if (modelMayRead(g)) forModel.push(g);
    }

    const ask = forModel.slice(0, MAX_FOR_MODEL);
    const afford = !(env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, userId)) >= env.monthlyBudgetUsd);
    if (ask.length && ctx.provider && afford) {
      try {
        const model = env.models.general;
        const result = await ctx.provider.json({ purpose: 'tidy', model: model.model, effort: model.effort, system: TIDY_SYSTEM, prompt: tidyPrompt(ask, new Date().toISOString().slice(0, 10)), schema: Tidied });
        await logCall(db, { userId, purpose: 'tidy', provider: result.provider ?? ctx.provider.name, model: result.model, taskClass: 'general', usage: result.usage, factIds: [...new Set(ask.flatMap((g) => g.facts.map((f) => f.id)))] });
        for (const p of fromVerdicts(ask, result.value?.groups ?? [], redact)) found.push({ ...p, foundBy: 'model' });
      } catch (err) {
        app.log.warn({ err }, 'tidying memory: the model call failed');
      }
    }

    let added = 0;
    for (const p of found) {
      if (p.open && added >= MAX_NEW) continue;
      const made = await db
        .insert(memorySuggestions)
        .values({ userId, key: p.key, kind: p.kind, factIds: p.factIds, text: p.text, foundBy: p.foundBy, status: p.open ? 'open' : 'dismissed', decidedAt: p.open ? null : new Date() })
        .onConflictDoNothing()
        .returning({ id: memorySuggestions.id });
      if (made.length && p.open) added += 1;
    }
    return added;
  }

  /**
   * Reads sources for things worth remembering and files each finding as a suggestion. One model call.
   * The caller decides what may be read: a file the owner pointed at, or items from a source they switched on.
   */
  async function learn(userId: string, sources: LearnSource[]): Promise<number> {
    const readable = sources.filter((s) => s.text.trim().length >= 40);
    if (!readable.length || !ctx.provider) return 0;
    if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, userId)) >= env.monthlyBudgetUsd) throw new HttpError(409, 'budget_spent', 'The monthly budget is used up, so I did not read it.');
    const all = await activeFacts(db, userId);
    // Only normal memories are shown, to avoid repeats; a private one is never sent to help with this.
    const existing = all.filter((f) => f.sensitivity === 'normal').slice(0, 150);
    const model = env.models.general;
    const result = await ctx.provider.json({ purpose: 'learn', model: model.model, effort: model.effort, system: LEARN_SYSTEM, prompt: learnPrompt({ sources: readable, existing, today: new Date().toISOString().slice(0, 10) }), schema: Learned });
    await logCall(db, { userId, purpose: 'learn', provider: result.provider ?? ctx.provider.name, model: result.model, taskClass: 'general', usage: result.usage, factIds: existing.map((f) => f.id), privateSent: readable.filter((s) => s.private).length, itemsSent: readable.length });
    let added = 0;
    for (const f of fromLearned(readable, result.value?.facts ?? [], all.map((x) => x.text), redact)) {
      const made = await db
        .insert(memorySuggestions)
        .values({ userId, key: f.key, kind: 'learn', factIds: [], text: f.text, foundBy: 'model', subject: f.subject, sensitivity: f.sensitivity, source: f.source, quote: f.quote })
        .onConflictDoNothing()
        .returning({ id: memorySuggestions.id });
      added += made.length;
    }
    return added;
  }

  /** The nightly read of sources the owner switched learning on for: what is new or changed since it was last read. */
  async function learnFromSources(userId: string) {
    const on = (await db.select().from(connectors).where(eq(connectors.userId, userId))).filter((c) => c.config.learn);
    if (!on.length) return;
    const names = new Map(on.map((c) => [c.id, c.name]));
    const fresh = await db
      .select()
      .from(items)
      .where(and(eq(items.userId, userId), inArray(items.connectorId, [...names.keys()]), dsql`(${items.learnedAt} is null or ${items.learnedAt} < ${items.sourceUpdatedAt})`))
      .orderBy(desc(items.sourceUpdatedAt))
      .limit(LEARN_ITEMS);
    if (!fresh.length) return;
    // Marked first, so an item is read once per version whatever happens to the call.
    await db.update(items).set({ learnedAt: new Date() }).where(inArray(items.id, fresh.map((i) => i.id)));
    await learn(userId, fresh.map((i) => ({ kind: i.kind, id: i.id, title: i.title, from: names.get(i.connectorId) ?? 'a connected source', text: `${i.title}\n${i.place}\n${i.text}`, private: i.sensitivity === 'private' })));
  }

  async function run(userId: string, day: string) {
    if (running) return;
    running = true;
    try {
      // Marked first, so whatever happens it is tried once a day and never loops on a failure.
      await db.update(users).set({ lastTidyDay: day }).where(eq(users.id, userId));
      await look(userId);
      await learnFromSources(userId).catch((err) => app.log.warn({ err }, 'learning from sources failed'));
    } finally {
      running = false;
    }
  }

  async function own(userId: string, id: string): Promise<Row> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found', 'No such suggestion.');
    const [row] = await db.select().from(memorySuggestions).where(and(eq(memorySuggestions.id, id), eq(memorySuggestions.userId, userId))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such suggestion.');
    return row;
  }

  app.get('/tidy', async (req): Promise<TidyPage> => page((await ctx.requireUser(req)).id));

  app.post('/tidy/run', async (req): Promise<TidyPage> => {
    const user = await ctx.requireUser(req);
    if (running) throw new HttpError(409, 'busy', 'I am already looking. Give it a moment.');
    await run(user.id, localTime(new Date(), user.timezone).date);
    return page(user.id);
  });

  // Accept: one memory is kept and takes the new wording, the rest are forgotten. Every step is in each memory's
  // history, and the whole thing can be undone for a day.
  app.post<{ Params: { id: string } }>('/tidy/:id/accept', async (req): Promise<TidyPage> => {
    const user = await ctx.requireUser(req);
    const row = await own(user.id, req.params.id);
    if (row.status !== 'open') throw new HttpError(409, 'decided', 'That one was already decided.');
    const { keep } = z.object({ keep: z.string().optional() }).parse(req.body ?? {});
    if (row.kind === 'learn') {
      // A new memory, in the owner's name: they read it and said yes.
      await db.transaction(async (tx) => {
        const [made] = await tx.insert(facts).values({ userId: user.id, text: row.text, subject: row.subject, sensitivity: row.sensitivity, source: row.source?.kind === 'file' ? 'file' : 'source' }).returning();
        await tx.insert(factHistory).values({ factId: made!.id, change: `Found in ${row.source ? `"${row.source.title.slice(0, 80)}" (${row.source.from})` : 'a source'}, accepted by you` });
        await tx.update(memorySuggestions).set({ status: 'accepted', decidedAt: new Date(), applied: { keptId: made!.id, previousText: '', removedIds: [] } }).where(eq(memorySuggestions.id, row.id));
      });
      return page(user.id);
    }
    const set = await db.select().from(facts).where(and(eq(facts.userId, user.id), inArray(facts.id, row.factIds), isNull(facts.deletedAt)));
    if (set.length !== row.factIds.length) {
      await db.delete(memorySuggestions).where(eq(memorySuggestions.id, row.id));
      throw new HttpError(409, 'stale', 'One of those memories has gone since I suggested this.');
    }
    const newest = [...set].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]!;
    let kept = newest;
    if (row.kind === 'conflict') {
      const chosen = set.find((f) => f.id === keep);
      if (!chosen) throw new HttpError(400, 'invalid_input', 'Say which one is true.');
      kept = chosen;
    }
    const text = row.kind === 'conflict' ? kept.text : row.text;
    const removed = set.filter((f) => f.id !== kept.id);
    // Never less private than anything it replaces.
    const sensitivity = set.some((f) => f.sensitivity === 'private') ? 'private' : finalSensitivity(text, kept.subject, 'normal');
    await db.transaction(async (tx) => {
      const now = new Date();
      if (text !== kept.text || sensitivity !== kept.sensitivity) {
        await tx.update(facts).set({ text, sensitivity, updatedAt: now }).where(eq(facts.id, kept.id));
        await tx.insert(factHistory).values({ factId: kept.id, change: `Tidied: ${removed.length + 1} memories said as one`, previousText: kept.text });
      }
      for (const f of removed) {
        await tx.update(facts).set({ deletedAt: now }).where(eq(facts.id, f.id));
        await tx.insert(factHistory).values({ factId: f.id, change: row.kind === 'conflict' ? 'Set aside: you said another memory is the true one' : 'Tidied: folded into another memory' });
      }
      await tx.update(memorySuggestions).set({ status: 'accepted', decidedAt: now, applied: { keptId: kept.id, previousText: kept.text, removedIds: removed.map((f) => f.id) } }).where(eq(memorySuggestions.id, row.id));
    });
    return page(user.id);
  });

  app.post<{ Params: { id: string } }>('/tidy/:id/dismiss', async (req): Promise<TidyPage> => {
    const user = await ctx.requireUser(req);
    const row = await own(user.id, req.params.id);
    if (row.status === 'open') await db.update(memorySuggestions).set({ status: 'dismissed', decidedAt: new Date() }).where(eq(memorySuggestions.id, row.id));
    return page(user.id);
  });

  // Undo puts back exactly what accepting changed, and leaves the suggestion dismissed so it is not raised again.
  app.post<{ Params: { id: string } }>('/tidy/:id/undo', async (req): Promise<TidyPage> => {
    const user = await ctx.requireUser(req);
    const row = await own(user.id, req.params.id);
    if (row.status !== 'accepted' || !row.applied) throw new HttpError(409, 'not_applied', 'There is nothing to undo there.');
    const did = row.applied;
    await db.transaction(async (tx) => {
      const now = new Date();
      const [kept] = await tx.select().from(facts).where(and(eq(facts.id, did.keptId), eq(facts.userId, user.id))).limit(1);
      if (row.kind === 'learn') {
        if (kept && !kept.deletedAt) {
          await tx.update(facts).set({ deletedAt: now }).where(eq(facts.id, kept.id));
          await tx.insert(factHistory).values({ factId: kept.id, change: 'Forgotten: you undid accepting it' });
        }
        await tx.update(memorySuggestions).set({ status: 'dismissed', decidedAt: now, applied: null }).where(eq(memorySuggestions.id, row.id));
        return;
      }
      // Only put the old wording back if the owner has not edited it since.
      if (kept && !kept.deletedAt && kept.text !== did.previousText && (row.kind === 'conflict' || kept.text === row.text)) {
        await tx.update(facts).set({ text: did.previousText, updatedAt: now }).where(eq(facts.id, kept.id));
        await tx.insert(factHistory).values({ factId: kept.id, change: 'Tidy-up undone', previousText: kept.text });
      }
      for (const id of did.removedIds) {
        const back = await tx.update(facts).set({ deletedAt: null, updatedAt: now }).where(and(eq(facts.id, id), eq(facts.userId, user.id))).returning({ id: facts.id });
        if (back.length) await tx.insert(factHistory).values({ factId: id, change: 'Restored: tidy-up undone' });
      }
      await tx.update(memorySuggestions).set({ status: 'dismissed', decidedAt: now, applied: null }).where(eq(memorySuggestions.id, row.id));
    });
    return page(user.id);
  });

  // The owner points at one file: that is their say-so to read it. Findings arrive as suggestions like the rest.
  app.post<{ Params: { id: string } }>('/files/:id/learn', async (req): Promise<TidyPage> => {
    const user = await ctx.requireUser(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw new HttpError(404, 'not_found', 'No such file.');
    const [file] = await db.select().from(files).where(and(eq(files.id, req.params.id), eq(files.userId, user.id))).limit(1);
    if (!file) throw new HttpError(404, 'not_found', 'No such file.');
    if (!file.text?.trim()) throw new HttpError(409, 'unreadable', 'I cannot read the text of that file.');
    if (!ctx.provider) throw new HttpError(409, 'no_model', 'No model is connected.');
    await db.update(files).set({ learnedAt: new Date() }).where(eq(files.id, file.id));
    await learn(user.id, [{ kind: 'file', id: file.id, title: file.name, from: 'a file you uploaded', text: file.text, private: false }]);
    return page(user.id);
  });

  // Every few minutes: once it is past the hour where the owner is and today has not been looked over, look.
  const timer = setInterval(async () => {
    if (running) return;
    try {
      const owners = await db.select({ id: users.id, timezone: users.timezone, lastTidyDay: users.lastTidyDay }).from(users);
      for (const owner of owners) {
        const local = localTime(new Date(), owner.timezone);
        if (local.minutes >= AFTER_HOUR * 60 && owner.lastTidyDay !== local.date) await run(owner.id, local.date);
      }
    } catch (err) {
      app.log.warn({ err }, 'tidying memory failed');
    }
  }, TICK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
