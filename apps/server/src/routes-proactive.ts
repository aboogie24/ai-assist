import { ProactivePatch, type Nudge, type ProactiveSettings } from '@ai-assist/core';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { items, nudges, users } from './db/schema.ts';
import { HttpError, type Ctx, type UserRow } from './http.ts';
import { DUE_LEAD_MIN, dueNudges, excerpt, isQuiet, isTime, isTimeOfDay, isTimezone, localTime, MAX_NUDGES_PER_DAY, readChatStream } from './proactive.ts';
import { monthSpendUsd } from './store.ts';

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
    maxPerDay: MAX_NUDGES_PER_DAY,
    modelReady: Boolean(ctx.provider),
  });

  const toNudge = (n: typeof nudges.$inferSelect, url: string | null): Nudge => ({ id: n.id, kind: n.kind, title: n.title, text: n.text, messageId: n.messageId, itemId: n.itemId, url: url?.startsWith('https://') ? url : null, createdAt: n.createdAt.toISOString() });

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
      .where(and(eq(nudges.userId, user.id), eq(nudges.day, local.date), inArray(nudges.kind, ['due', 'event'])));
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
    return added;
  }

  app.get('/proactive', async (req): Promise<ProactiveSettings> => settings(await ctx.requireUser(req)));

  app.put('/proactive', async (req): Promise<ProactiveSettings> => {
    const user = await ctx.requireUser(req);
    const patch = ProactivePatch.parse(req.body);
    for (const t of [patch.briefAt, patch.reviewAt, patch.quietStart, patch.quietEnd]) if (t !== undefined && !isTimeOfDay(t)) throw new HttpError(400, 'invalid_input', 'Times are written as HH:MM, like 07:30.');
    if (patch.timezone !== undefined && !isTimezone(patch.timezone)) throw new HttpError(400, 'invalid_input', 'That is not a time zone this server knows.');
    const set: Partial<typeof users.$inferInsert> = {};
    if (patch.enabled !== undefined) set.proactive = patch.enabled;
    if (patch.timezone !== undefined) set.timezone = patch.timezone;
    if (patch.briefAt !== undefined) set.briefAt = patch.briefAt;
    if (patch.reviewDay !== undefined) set.reviewDay = patch.reviewDay;
    if (patch.reviewAt !== undefined) set.reviewAt = patch.reviewAt;
    if (patch.quietStart !== undefined) set.quietStart = patch.quietStart;
    if (patch.quietEnd !== undefined) set.quietEnd = patch.quietEnd;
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
