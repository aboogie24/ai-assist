import { ROUTINE_LIMITS, RoutineInput, RoutinePatch, type Routine } from '@ai-assist/core';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { errands, messages, routines, users } from './db/schema.ts';
import { HttpError, type Ctx, type UserRow } from './http.ts';
import { redact } from './memory.ts';
import { localTime } from './proactive.ts';
import { BUDGET_PROBLEM, isDue, NO_MODEL_PROBLEM, SAVED_TEXT, settled, toRoutine, type RoutineRow, SKIPPED_TITLE, START_PROBLEM } from './routines.ts';
import { monthSpendUsd } from './store.ts';

const TICK_MS = 60_000;

/**
 * Routines: kept by the owner, looked at once a minute, and run by starting an errand exactly as the owner would.
 * Nothing here talks to a model; a run is an errand and goes through everything an errand goes through.
 */
export function routineRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  let looking = false;

  const mine = async (userId: string, id: string): Promise<RoutineRow> => {
    const [row] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(routines).where(and(eq(routines.id, id), eq(routines.userId, userId))).limit(1) : [];
    if (!row) throw new HttpError(404, 'not_found', 'That routine no longer exists.');
    return row;
  };

  const room = async (userId: string) => {
    const saved = await db.select({ id: routines.id }).from(routines).where(and(eq(routines.userId, userId), eq(routines.status, 'saved')));
    if (saved.length >= ROUTINE_LIMITS.count) throw new HttpError(409, 'too_many', `You have ${saved.length} routines, which is the most I keep. Delete one first.`);
  };

  /** Starts one run. Throws what starting an errand throws; the caller decides what that means. */
  async function run(row: RoutineRow): Promise<RoutineRow> {
    if (!ctx.errands) throw new HttpError(503, 'not_ready', 'Errands have not started yet.');
    let conversationId = row.conversationId;
    let started;
    try {
      started = await ctx.errands.start(row.userId, { text: row.text, conversationId, web: row.web, routineId: row.id });
    } catch (err) {
      // Its conversation was deleted between the look and the start: begin a new one.
      if (!(err instanceof HttpError) || err.status !== 404 || !conversationId) throw err;
      started = await ctx.errands.start(row.userId, { text: row.text, conversationId: null, web: row.web, routineId: row.id });
    }
    conversationId = started.conversationId;
    const [fresh] = await db.update(routines).set({ conversationId, lastRunAt: new Date(), problem: null }).where(eq(routines.id, row.id)).returning();
    return fresh ?? row;
  }

  /** One look at one owner's routines. Returns how many it started. */
  async function check(user: UserRow, now = new Date()): Promise<number> {
    const local = localTime(now, user.timezone);
    let started = 0;
    const rows = await db.select().from(routines).where(and(eq(routines.userId, user.id), eq(routines.status, 'saved'), eq(routines.enabled, true))).orderBy(asc(routines.createdAt));
    for (const row of rows) {
      if (!isDue(row, local)) continue;
      // A run that did not happen is told to the owner once: the day is marked, so this is not repeated every minute.
      const told = () => ctx.notify(user.id, { title: SKIPPED_TITLE, tag: `routine-skipped:${row.id}:${local.date}` });
      const skip = async (problem: string) => {
        await db.update(routines).set({ lastRunDay: local.date, problem }).where(eq(routines.id, row.id));
        await told();
      };
      // On her own she stops spending at the cap, and says so on the routine rather than in the conversation.
      if (!ctx.provider) {
        await skip(NO_MODEL_PROBLEM);
        continue;
      }
      if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd) {
        await skip(BUDGET_PROBLEM);
        continue;
      }
      try {
        // Marked first, so whatever happens it starts once a day.
        await db.update(routines).set({ lastRunDay: local.date }).where(eq(routines.id, row.id));
        await run(row);
        started += 1;
      } catch (err) {
        if (err instanceof HttpError && err.code === 'too_many') {
          // The queue is full: leave it for the next look, while its time lasts.
          await db.update(routines).set({ lastRunDay: row.lastRunDay }).where(eq(routines.id, row.id));
          break;
        }
        app.log.warn({ err }, 'a routine could not be started');
        await db.update(routines).set({ problem: START_PROBLEM }).where(eq(routines.id, row.id));
        await told();
      }
    }
    return started;
  }

  const zone = (user: UserRow) => localTime(new Date(), user.timezone);

  app.get('/routines', async (req): Promise<Routine[]> => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(routines).where(and(eq(routines.userId, user.id), eq(routines.status, 'saved'))).orderBy(asc(routines.createdAt));
    return rows.map(toRoutine);
  });

  app.post('/routines', async (req): Promise<Routine> => {
    const user = await ctx.requireUser(req);
    const input = RoutineInput.parse(req.body);
    await room(user.id);
    let text = input.text ? redact(input.text) : null;
    let web = input.web ?? null;
    let from: string | null = null;
    if (input.fromErrand) {
      // Repeat a finished errand: what was asked is the owner's own message, and it keeps to the web or off it as that one did.
      const [found] = await db
        .select({ e: errands, asked: messages.content })
        .from(errands)
        .innerJoin(messages, eq(messages.id, errands.requestMessageId))
        .where(and(eq(errands.id, input.fromErrand), eq(errands.userId, user.id)))
        .limit(1);
      if (!found) throw new HttpError(404, 'not_found', 'That errand no longer exists.');
      if (found.e.routineId) throw new HttpError(409, 'already', 'That one already repeats.');
      text = found.asked.slice(0, ROUTINE_LIMITS.text);
      if (input.web === undefined) web = found.e.web;
      from = found.e.id;
    }
    if (!text) throw new HttpError(400, 'invalid_input', 'Say what I should do each time.');
    const when = { cadence: input.cadence, weekday: input.cadence === 'weekly' ? (input.weekday ?? 1) : null, at: input.at };
    const [made] = await db.insert(routines).values({ userId: user.id, text, ...when, web, status: 'saved', lastRunDay: settled(when, zone(user)) }).returning();
    if (from) await db.update(errands).set({ routineId: made!.id }).where(eq(errands.id, from));
    return toRoutine(made!);
  });

  /** Applies a change, and settles "already run today" again when the time or the days moved or it was switched back on. */
  async function change(user: UserRow, row: RoutineRow, patch: RoutinePatch, extra: Partial<RoutineRow> = {}): Promise<RoutineRow> {
    const set: Partial<RoutineRow> = { ...extra };
    if (patch.text !== undefined) set.text = redact(patch.text);
    if (patch.cadence !== undefined) set.cadence = patch.cadence;
    if (patch.weekday !== undefined) set.weekday = patch.weekday;
    if (patch.at !== undefined) set.at = patch.at;
    if (patch.web !== undefined) set.web = patch.web;
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    const next = { ...row, ...set };
    if (next.cadence !== 'weekly') set.weekday = null;
    else if (next.weekday === null) set.weekday = 1;
    const moved = next.cadence !== row.cadence || next.at !== row.at || (set.weekday ?? next.weekday) !== row.weekday || (next.enabled && !row.enabled) || next.status !== row.status;
    // Not run again today if it already has; otherwise it waits for its next time rather than going off at once.
    if (moved && !(row.lastRunDay === zone(user).date && row.lastRunAt)) set.lastRunDay = settled({ cadence: next.cadence, weekday: set.weekday ?? next.weekday, at: next.at }, zone(user));
    if (patch.enabled) set.problem = null;
    if (!Object.keys(set).length) return row;
    const [fresh] = await db.update(routines).set(set).where(eq(routines.id, row.id)).returning();
    return fresh ?? row;
  }

  app.patch<{ Params: { id: string } }>('/routines/:id', async (req): Promise<Routine> => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    if (row.status !== 'saved') throw new HttpError(409, 'not_saved', 'Save it first.');
    return toRoutine(await change(user, row, RoutinePatch.parse(req.body)));
  });

  // Accepts one she offered, with any change made on the card. Until this, an offer is only words on a reply.
  app.post<{ Params: { id: string } }>('/routines/:id/save', async (req): Promise<Routine> => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    if (row.status === 'saved') return toRoutine(row);
    await room(user.id);
    const { enabled: _enabled, ...patch } = RoutinePatch.parse(req.body ?? {});
    const saved = await change(user, row, patch, { status: 'saved', enabled: true });
    // The reply stops offering and says what happened, which is also what she reads back later.
    if (row.messageId) await db.update(messages).set({ content: SAVED_TEXT }).where(eq(messages.id, row.messageId));
    return toRoutine(saved);
  });

  // Once now, whatever its time. It does not count as today's run.
  app.post<{ Params: { id: string } }>('/routines/:id/run', async (req): Promise<Routine> => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    if (row.status !== 'saved') throw new HttpError(409, 'not_saved', 'Save it first.');
    return toRoutine(await run(row));
  });

  app.delete<{ Params: { id: string } }>('/routines/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    await db.delete(routines).where(eq(routines.id, row.id));
    return { ok: true };
  });

  // Every minute, for every owner. One pass at a time.
  const timer = setInterval(async () => {
    if (looking) return;
    looking = true;
    try {
      const owners = await db.selectDistinct({ user: users }).from(users).innerJoin(routines, and(eq(routines.userId, users.id), eq(routines.status, 'saved'), eq(routines.enabled, true)));
      for (const { user } of owners) await check(user);
    } catch (err) {
      app.log.warn({ err }, 'the look at routines failed');
    } finally {
      looking = false;
    }
  }, TICK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  // Looks right now instead of waiting for the next minute.
  app.post('/routines/check', async (req) => ({ started: await check(await ctx.requireUser(req)) }));
}
