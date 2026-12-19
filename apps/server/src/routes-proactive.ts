import { ProactivePatch, type Nudge, type ProactiveSettings } from '@ai-assist/core';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, sql as dsql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { ownerBlock } from './persona.ts';
import { facts, items, nudges, users } from './db/schema.ts';
import { HttpError, type Ctx, type UserRow } from './http.ts';
import { DUE_LEAD_MIN, dueNudges, excerpt, isQuiet, isTime, isTimeOfDay, isTimezone, localTime, MAIL_BATCH, MAIL_SYSTEM, mailNudges, mailPrompt, MAX_NUDGES_PER_DAY, NOTICE_SYSTEM, noticePrompt, readChatStream } from './proactive.ts';
import { logCall, monthSpendUsd } from './store.ts';

const Picked = z.object({ need: z.array(z.object({ n: z.number().int(), why: z.string() })) });
const Noticed = z.object({ nudges: z.array(z.object({ title: z.string(), text: z.string() })) });

const TICK_MS = 60_000;
/** After a brief or review fails, it is not tried again for this long. */
const RETRY_AFTER_MS = 30 * 60_000;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export function proactiveRoutes(app: FastifyInstance, ctx: Ctx & { internalToken(userId: string): string }) {
  const { db, env } = ctx;
  const failedAt = new Map<string, number>();
  let running = false;

  const settings = (u: UserRow): ProactiveSettings => ({
    enabled: u.proactive,
    timezone: u.timezone,
    briefAt: u.briefAt,
    reviewDay: u.reviewDay,
    reviewAt: u.reviewAt,
    quietStart: u.quietStart,
    quietEnd: u.quietEnd,
    noticeAt: u.noticeAt,
    mailAlerts: u.mailAlerts,
    maxPerDay: MAX_NUDGES_PER_DAY,
    modelReady: Boolean(ctx.provider),
  });

  const toNudge = (n: typeof nudges.$inferSelect, url: string | null): Nudge => ({ id: n.id, kind: n.kind, title: n.title, text: n.text, messageId: n.messageId, itemId: n.itemId, taskId: n.taskId, url: url?.startsWith('https://') ? url : null, createdAt: n.createdAt.toISOString() });

  const has = async (userId: string, key: string) => (await db.select({ id: nudges.id }).from(nudges).where(and(eq(nudges.userId, userId), eq(nudges.dedupeKey, key))).limit(1)).length > 0;

  /**
   * Asks for a brief or a review the same way the owner would, through the chat route, so it goes through the same
   * privacy gate and budget rules and lands in the Stream. Returns false if it could not be written.
   */
  async function ask(user: UserRow, kind: 'brief' | 'review', key: string, day: string): Promise<boolean> {
    if (!ctx.provider) return false;
    if (Date.now() - (failedAt.get(`${user.id}:${kind}`) ?? 0) < RETRY_AFTER_MS) return false;
    // At the cap she stops spending on her own; the owner can still ask.
    if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd) return false;
    const res = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { authorization: `Bearer ${ctx.internalToken(user.id)}`, 'content-type': 'application/json' },
      payload: kind === 'brief' ? { text: 'Brief me on today.', brief: true } : { text: 'Review my week.', review: true },
    });
    const reply = readChatStream(res.body);
    if (res.statusCode !== 200 || reply.error || !reply.messageId || !reply.content) {
      failedAt.set(`${user.id}:${kind}`, Date.now());
      app.log.warn({ kind, status: res.statusCode, error: reply.error }, 'scheduled message could not be written');
      return false;
    }
    const title = kind === 'brief' ? 'Your morning brief' : 'Your week in review';
    const made = await db.insert(nudges).values({ userId: user.id, kind, title, text: excerpt(reply.content), dedupeKey: key, day, messageId: reply.messageId }).onConflictDoNothing().returning({ id: nudges.id });
    // Only the title goes out as a notification; the brief itself stays in the Stream.
    if (made.length) await ctx.notify(user.id, { title, tag: key, messageId: reply.messageId });
    return true;
  }

  /**
   * Her own look over the day: one model call that may raise up to two things the fixed rules would miss.
   * It is shown only normal memories and normal items; private ones are never sent without the owner's say.
   */
  async function notice(user: UserRow, day: string, room: number, now: Date): Promise<number> {
    // Marked first, so whatever happens it is tried once a day and never loops on a failure.
    await db.update(users).set({ lastNoticeDay: day }).where(eq(users.id, user.id));
    if (!ctx.provider || room <= 0) return 0;
    if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd) return 0;
    const told = await db.select({ id: facts.id, subject: facts.subject, text: facts.text }).from(facts).where(and(eq(facts.userId, user.id), isNull(facts.deletedAt), eq(facts.sensitivity, 'normal'))).orderBy(desc(facts.updatedAt)).limit(60);
    const span = 3 * 86_400_000;
    const stamp = (at: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: user.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    const normal = and(eq(items.userId, user.id), eq(items.sensitivity, 'normal'));
    const soon = await db.select({ kind: items.kind, title: items.title, place: items.place, dueAt: items.dueAt }).from(items).where(and(normal, eq(items.done, false), isNotNull(items.dueAt), gt(items.dueAt, new Date(now.getTime() - span)), lt(items.dueAt, new Date(now.getTime() + span)))).orderBy(items.dueAt).limit(40);
    const changed = await db.select({ kind: items.kind, title: items.title, place: items.place }).from(items).where(and(normal, gt(items.sourceUpdatedAt, new Date(now.getTime() - 86_400_000)))).orderBy(desc(items.sourceUpdatedAt)).limit(25);
    if (told.length + soon.length + changed.length === 0) return 0;
    const raised = await db.select({ title: nudges.title }).from(nudges).where(and(eq(nudges.userId, user.id), eq(nudges.day, day)));
    let found: z.infer<typeof Noticed>['nudges'] = [];
    try {
      const model = env.models.general;
      const result = await ctx.provider.json({
        purpose: 'nudge',
        model: model.model,
        effort: model.effort,
        system: NOTICE_SYSTEM,
        prompt: noticePrompt({ now: stamp(now), facts: told, soon: soon.map((i) => ({ kind: i.kind, title: i.title, place: i.place, when: `${i.kind === 'event' ? 'starts' : 'due'} ${stamp(i.dueAt!)}` })), changed, raised: raised.map((r) => r.title), owner: ownerBlock({ mission: user.mission, about: user.aboutOwner, style: user.workStyle }) || undefined }),
        schema: Noticed,
      });
      await logCall(db, { userId: user.id, purpose: 'nudge', provider: result.provider ?? ctx.provider.name, model: result.model, taskClass: 'general', usage: result.usage, factIds: told.map((f) => f.id), itemsSent: soon.length + changed.length });
      found = result.value?.nudges ?? [];
    } catch (err) {
      app.log.warn({ err }, 'her look over the day failed');
      return 0;
    }
    let added = 0;
    for (const [i, n] of found.slice(0, Math.min(2, room)).entries()) {
      const title = n.title.replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!title) continue;
      const made = await db.insert(nudges).values({ userId: user.id, kind: 'notice', title, text: excerpt(n.text, 300), dedupeKey: `notice:${day}:${i}`, day }).onConflictDoNothing().returning({ id: nudges.id });
      if (made.length) {
        await ctx.notify(user.id, { title, tag: `notice:${day}:${i}` });
        added += 1;
      }
    }
    return added;
  }

  /**
   * Mail stored since the last look: one quick model call picks out what needs the owner. Private mail is never
   * sent. The first look after it is turned on only marks the moment, so mail already there is not raised.
   */
  async function mail(user: UserRow, day: string, room: number, now: Date): Promise<number> {
    const since = user.mailSeenAt;
    if (!since) {
      await db.update(users).set({ mailSeenAt: now }).where(eq(users.id, user.id));
      return 0;
    }
    const fresh = await db
      .select({ id: items.id, from: items.place, subject: items.title, text: items.text, syncedAt: items.syncedAt })
      .from(items)
      .where(and(eq(items.userId, user.id), eq(items.kind, 'email'), eq(items.sensitivity, 'normal'), gt(items.syncedAt, since), gt(items.sourceUpdatedAt, new Date(since.getTime() - 86_400_000))))
      .orderBy(items.syncedAt)
      .limit(MAIL_BATCH);
    if (!fresh.length) return 0;
    if (!ctx.provider || room <= 0) return 0;
    if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd) return 0;
    // Marked first, so a failure is never tried again on the same mail.
    await db.update(users).set({ mailSeenAt: fresh[fresh.length - 1]!.syncedAt }).where(eq(users.id, user.id));
    let picks: z.infer<typeof Picked>['need'] = [];
    try {
      const model = env.models.quick;
      const result = await ctx.provider.json({ purpose: 'nudge', model: model.model, effort: model.effort, system: MAIL_SYSTEM, prompt: mailPrompt(fresh), schema: Picked });
      await logCall(db, { userId: user.id, purpose: 'nudge', provider: result.provider ?? ctx.provider.name, model: result.model, taskClass: 'quick', usage: result.usage, factIds: [], itemsSent: fresh.length });
      picks = result.value?.need ?? [];
    } catch (err) {
      app.log.warn({ err }, 'her look at new mail failed');
      return 0;
    }
    let added = 0;
    for (const draft of mailNudges(fresh, picks).slice(0, room)) {
      const made = await db.insert(nudges).values({ userId: user.id, day, ...draft }).onConflictDoNothing().returning({ id: nudges.id });
      if (made.length) {
        await ctx.notify(user.id, { title: draft.title, tag: draft.dedupeKey });
        added += 1;
      }
    }
    return added;
  }

  /** One look at what is worth raising for one owner. Returns how many nudges it added. */
  async function check(user: UserRow, now = new Date()): Promise<number> {
    const local = localTime(now, user.timezone);
    let added = 0;

    if (isTime(local.minutes, user.briefAt) && !(await has(user.id, `brief:${local.date}`)) && (await ask(user, 'brief', `brief:${local.date}`, local.date))) added += 1;
    if (local.weekday === user.reviewDay && isTime(local.minutes, user.reviewAt) && !(await has(user.id, `review:${local.date}`)) && (await ask(user, 'review', `review:${local.date}`, local.date))) added += 1;

    if (isQuiet(local.minutes, user.quietStart, user.quietEnd)) return added;
    const [{ today } = { today: 0 }] = await db
      .select({ today: dsql<number>`count(*)` })
      .from(nudges)
      .where(and(eq(nudges.userId, user.id), eq(nudges.day, local.date), inArray(nudges.kind, ['due', 'event', 'notice'])));
    let room = MAX_NUDGES_PER_DAY - Number(today);
    if (room <= 0) return added;

    const lead = DUE_LEAD_MIN * 60_000;
    const soon = await db
      .select({ id: items.id, kind: items.kind, title: items.title, place: items.place, dueAt: items.dueAt, done: items.done })
      .from(items)
      .where(and(eq(items.userId, user.id), eq(items.done, false), isNotNull(items.dueAt), gt(items.dueAt, new Date(now.getTime() - lead)), lt(items.dueAt, new Date(now.getTime() + lead))))
      .limit(500);
    for (const draft of dueNudges(soon, now, user.timezone)) {
      if (room <= 0) break;
      const made = await db.insert(nudges).values({ userId: user.id, day: local.date, ...draft }).onConflictDoNothing().returning({ id: nudges.id });
      if (made.length) {
        await ctx.notify(user.id, { title: draft.title, tag: draft.dedupeKey });
        added += 1;
        room -= 1;
      }
    }
    // Her own task list: a reminder whose time has come. Quiet hours hold it back until they end.
    for (const draft of ctx.tasks ? await ctx.tasks.due(user.id, now, user.timezone) : []) {
      if (room <= 0) break;
      const made = await db.insert(nudges).values({ userId: user.id, day: local.date, ...draft }).onConflictDoNothing().returning({ id: nudges.id });
      if (made.length) {
        await ctx.notify(user.id, { title: draft.title, tag: draft.dedupeKey });
        added += 1;
        room -= 1;
      }
    }
    if (user.mailAlerts) {
      const raised = await mail(user, local.date, room, now);
      added += raised;
      room -= raised;
    }
    // Last, so she knows what the rules already raised and does not say it again.
    if (user.noticeAt && user.lastNoticeDay !== local.date && isTime(local.minutes, user.noticeAt)) added += await notice(user, local.date, room, now);
    return added;
  }

  app.get('/proactive', async (req): Promise<ProactiveSettings> => settings(await ctx.requireUser(req)));

  app.put('/proactive', async (req): Promise<ProactiveSettings> => {
    const user = await ctx.requireUser(req);
    const patch = ProactivePatch.parse(req.body);
    for (const t of [patch.briefAt, patch.reviewAt, patch.quietStart, patch.quietEnd, patch.noticeAt ?? undefined]) if (t !== undefined && !isTimeOfDay(t)) throw new HttpError(400, 'invalid_input', 'Times are written as HH:MM, like 07:30.');
    if (patch.timezone !== undefined && !isTimezone(patch.timezone)) throw new HttpError(400, 'invalid_input', 'That is not a time zone this server knows.');
    const set: Partial<typeof users.$inferInsert> = {};
    if (patch.enabled !== undefined) set.proactive = patch.enabled;
    if (patch.timezone !== undefined) set.timezone = patch.timezone;
    if (patch.briefAt !== undefined) set.briefAt = patch.briefAt;
    if (patch.reviewDay !== undefined) set.reviewDay = patch.reviewDay;
    if (patch.reviewAt !== undefined) set.reviewAt = patch.reviewAt;
    if (patch.quietStart !== undefined) set.quietStart = patch.quietStart;
    if (patch.quietEnd !== undefined) set.quietEnd = patch.quietEnd;
    if (patch.noticeAt !== undefined) set.noticeAt = patch.noticeAt;
    // Turned on afresh, the look starts from now.
    if (patch.mailAlerts !== undefined) {
      set.mailAlerts = patch.mailAlerts;
      if (patch.mailAlerts && !user.mailAlerts) set.mailSeenAt = new Date();
    }
    if (!Object.keys(set).length) return settings(user);
    const [fresh] = await db.update(users).set(set).where(eq(users.id, user.id)).returning();
    return settings(fresh!);
  });

  // Looks right now instead of waiting for the next minute. The same rules apply: times, quiet hours, the daily cap.
  app.post('/proactive/check', async (req) => {
    const user = await ctx.requireUser(req);
    if (!user.proactive) throw new HttpError(409, 'proactive_off', 'Turn proactivity on first.');
    return { added: await check(user) };
  });

  app.get('/nudges', async (req): Promise<Nudge[]> => {
    const user = await ctx.requireUser(req);
    // With the link to the card or event it is about, when the source gave one.
    const rows = await db
      .select({ n: nudges, url: items.url })
      .from(nudges)
      .leftJoin(items, eq(items.id, nudges.itemId))
      .where(and(eq(nudges.userId, user.id), isNull(nudges.dismissedAt)))
      .orderBy(desc(nudges.createdAt))
      .limit(30);
    return rows.map((r) => toNudge(r.n, r.url));
  });

  app.post<{ Params: { id: string } }>('/nudges/:id/dismiss', async (req) => {
    const user = await ctx.requireUser(req);
    if (req.params.id === 'all') await db.update(nudges).set({ dismissedAt: new Date() }).where(and(eq(nudges.userId, user.id), isNull(nudges.dismissedAt)));
    else if (isUuid(req.params.id)) await db.update(nudges).set({ dismissedAt: new Date() }).where(and(eq(nudges.userId, user.id), eq(nudges.id, req.params.id)));
    else throw new HttpError(404, 'not_found', 'No such nudge.');
    return { ok: true };
  });

  // A reminder from the task list, answered where it was raised: finished, or put off.
  app.post<{ Params: { id: string } }>('/nudges/:id/task', async (req) => {
    const user = await ctx.requireUser(req);
    const { answer } = z.object({ answer: z.enum(['done', 'hour', 'tomorrow']) }).parse(req.body);
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found', 'No such nudge.');
    const [nudge] = await db.select().from(nudges).where(and(eq(nudges.userId, user.id), eq(nudges.id, req.params.id))).limit(1);
    if (!nudge?.taskId || !ctx.tasks) throw new HttpError(404, 'not_found', 'That is not a reminder from your task list.');
    const ok = await ctx.tasks.answer(user.id, nudge.taskId, answer, user.timezone);
    await db.update(nudges).set({ dismissedAt: new Date() }).where(eq(nudges.id, nudge.id));
    if (!ok) throw new HttpError(409, 'task_closed', 'That task is already finished or dropped.');
    return { ok: true };
  });

  // Every minute, for whoever has proactivity on. One pass at a time, so a slow brief is never started twice.
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      for (const user of await db.select().from(users).where(eq(users.proactive, true))) await check(user);
    } catch (err) {
      app.log.warn({ err }, 'proactive check failed');
    } finally {
      running = false;
    }
  }, TICK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
