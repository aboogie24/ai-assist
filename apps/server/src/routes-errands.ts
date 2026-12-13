import { ERRAND_LIMITS, ErrandInput, type Errand, type ErrandStarted } from '@ai-assist/core';
import { and, asc, eq, inArray, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { conversations, errands, messages } from './db/schema.ts';
import { DONE_TITLE, FAILED_TITLE, isTemporary, outOfTime, RESTART_PROBLEM, RESTARTED_STEP, RETRY_STEP, STARTED_TEXT, toErrand, type ErrandRow } from './errands.ts';
import { HttpError, type Ctx, type ErrandRun } from './http.ts';
import { redact } from './memory.ts';
import { readChatStream } from './proactive.ts';
import { filesByIds } from './routes-stream.ts';
import { monthSpendUsd, toMessages } from './store.ts';

/** How long to wait before the one retry after a failure that looks temporary. */
const RETRY_WAIT_MS = 20_000;

/**
 * Errands: started by the owner or accepted from an offer, worked on one at a time in this process, and answered
 * through the chat route so that an errand goes through the same privacy gate, budget and logging as any reply.
 */
export function errandRoutes(app: FastifyInstance, ctx: Ctx, internalToken: (userId: string) => string) {
  const { db, env } = ctx;
  /** Runs the chat route has not picked up yet. Only an errand in here can be claimed, and only once. */
  const waiting = new Map<string, { userId: string; run: ErrandRun }>();
  const live = new Map<string, AbortController>();
  let busy = false;
  /** Set when the server is shutting down: an errand cut off by that is left as it is, for the next start to pick up. */
  let closing = false;

  ctx.errands = {
    claim(errandId, userId) {
      const held = waiting.get(errandId);
      if (!held || held.userId !== userId) return null;
      waiting.delete(errandId);
      return held.run;
    },
    async offer(input) {
      await db.insert(errands).values({ ...input, status: 'offered' });
    },
    // Set below, once the queue it needs is defined.
    start: () => Promise.reject(new Error('errands have not started')),
  };

  const mine = async (userId: string, id: string): Promise<ErrandRow> => {
    const [row] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(errands).where(and(eq(errands.id, id), eq(errands.userId, userId))).limit(1) : [];
    if (!row) throw new HttpError(404, 'not_found', 'That errand no longer exists.');
    return row;
  };

  /** Ends an errand that is still running. One that the owner stopped meanwhile is left as stopped. */
  const finish = (id: string, set: Partial<ErrandRow>) => db.update(errands).set({ ...set, finishedAt: new Date() }).where(and(eq(errands.id, id), eq(errands.status, 'running'))).returning({ id: errands.id });

  async function work(row: ErrandRow) {
    const began = await db.update(errands).set({ status: 'running', startedAt: new Date(), attempts: dsql`${errands.attempts} + 1` }).where(and(eq(errands.id, row.id), eq(errands.status, 'queued'))).returning({ id: errands.id });
    if (began.length === 0) return;
    if (!ctx.provider) return void (await finish(row.id, { status: 'failed', problem: 'No model is connected, so I could not start this.' }));
    if (env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, row.userId)) >= env.monthlyBudgetUsd) return void (await finish(row.id, { status: 'failed', problem: 'The monthly budget is used up, so I did not start this.' }));

    const abort = new AbortController();
    let saving: Promise<void> = Promise.resolve();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, env.errandMaxMinutes * 60_000);
    live.set(row.id, abort);
    // Appended in the database, one after another, so steps close together keep their order and none is lost.
    const step = (text: string) => {
      const at = new Date().toISOString();
      saving = saving
        .then(() =>
          db
            .update(errands)
            .set({ steps: dsql`${errands.steps} || ${JSON.stringify([{ at, text }])}::jsonb` })
            .where(and(eq(errands.id, row.id), dsql`jsonb_array_length(${errands.steps}) < ${ERRAND_LIMITS.steps}`)),
        )
        .then(() => {})
        .catch(() => {});
    };
    /** One go at it through the chat route. The run can be claimed once, so it is handed over afresh each time. */
    const attempt = async (): Promise<{ messageId: string | null; error: string | null }> => {
      waiting.set(row.id, {
        userId: row.userId,
        run: {
          conversationId: row.conversationId,
          requestMessageId: row.requestMessageId,
          signal: abort.signal,
          began: (web) => void db.update(errands).set({ web }).where(eq(errands.id, row.id)).catch(() => {}),
          step,
        },
      });
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/chat',
          headers: { authorization: `Bearer ${internalToken(row.userId)}`, 'content-type': 'application/json' },
          // The text is a stand-in the route does not read: what to work on is the owner's own message.
          payload: { text: 'errand', errand: row.id, ...(row.webAsked === null ? {} : { web: row.webAsked }) },
        });
        const reply = readChatStream(res.body);
        return res.statusCode === 200 && reply.messageId && reply.content ? { messageId: reply.messageId, error: null } : { messageId: null, error: reply.error ?? 'Something went wrong while I was working on this.' };
      } catch (err) {
        app.log.error({ err }, 'errand failed');
        return { messageId: null, error: 'Something went wrong while I was working on this.' };
      } finally {
        waiting.delete(row.id);
      }
    };
    let outcome: { messageId: string | null; error: string | null } = { messageId: null, error: null };
    try {
      outcome = await attempt();
      // The model provider being busy or out of reach usually passes: one more try, after a pause, inside the same time limit.
      if (!outcome.messageId && !abort.signal.aborted && isTemporary(outcome.error)) {
        step(RETRY_STEP);
        await new Promise<void>((resolve) => {
          const wait = setTimeout(resolve, RETRY_WAIT_MS);
          abort.signal.addEventListener('abort', () => {
            clearTimeout(wait);
            resolve();
          });
        });
        if (!abort.signal.aborted) outcome = await attempt();
      }
    } finally {
      clearTimeout(timer);
      live.delete(row.id);
      await saving;
    }
    // Cut off by the server shutting down: left as running, and started over when the server is back.
    if (closing && !outcome.messageId) return;
    const ended = outcome.messageId
      ? await finish(row.id, { status: 'done', resultMessageId: outcome.messageId })
      : await finish(row.id, { status: 'failed', problem: timedOut ? outOfTime(env.errandMaxMinutes) : outcome.error });
    // Nothing is sent for one the owner stopped: they already know.
    if (ended.length) await ctx.notify(row.userId, { title: outcome.messageId ? DONE_TITLE : FAILED_TITLE, tag: `errand:${row.id}`, ...(outcome.messageId ? { messageId: outcome.messageId } : {}) });
  }

  /** Works through what is waiting, oldest first, one at a time. Safe to call at any moment. */
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const [next] = await db.select().from(errands).where(eq(errands.status, 'queued')).orderBy(asc(errands.createdAt)).limit(1);
        if (!next) break;
        await work(next);
      }
    } catch (err) {
      app.log.error({ err }, 'the errand queue stopped');
    } finally {
      busy = false;
    }
  }

  // An errand that was running when the server stopped cannot be picked up where it was, so it is started over:
  // once. One that has already been started over is given up on, and the owner is told.
  app.addHook('onReady', async () => {
    const cut = await db.select().from(errands).where(eq(errands.status, 'running'));
    for (const row of cut) {
      if (row.attempts < ERRAND_LIMITS.starts) {
        await db
          .update(errands)
          .set({ status: 'queued', startedAt: null, steps: [...row.steps, { at: new Date().toISOString(), text: RESTARTED_STEP }].slice(-ERRAND_LIMITS.steps) })
          .where(and(eq(errands.id, row.id), eq(errands.status, 'running')));
      } else {
        const ended = await finish(row.id, { status: 'failed', problem: RESTART_PROBLEM });
        if (ended.length) await ctx.notify(row.userId, { title: FAILED_TITLE, tag: `errand:${row.id}` });
      }
    }
    void pump();
  });
  // The queue is normally set going by whatever adds to it. This catches anything left waiting after it stopped on an error.
  const tick = setInterval(() => void pump(), 60_000);
  tick.unref();
  app.addHook('onClose', async () => {
    closing = true;
    clearInterval(tick);
    for (const abort of live.values()) abort.abort();
  });

  async function start(userId: string, input: { text: string; conversationId?: string | null; web?: boolean | null; routineId?: string; fileIds?: string[] }) {
    if (!ctx.provider) throw new HttpError(503, 'no_model', 'No model is connected yet. Add ANTHROPIC_API_KEY to .env and restart the server.');
    const open = await db.select({ id: errands.id }).from(errands).where(and(eq(errands.userId, userId), inArray(errands.status, ['queued', 'running'])));
    if (open.length >= ERRAND_LIMITS.waiting) throw new HttpError(409, 'too_many', `I am already working through ${open.length} things. Wait for one to finish, or stop one.`);
    // The same filter as any message: before anything is stored or sent to a model.
    const text = redact(input.text);
    const attached = await filesByIds(db, userId, input.fileIds ?? []);
    if (attached.length !== (input.fileIds?.length ?? 0)) throw new HttpError(404, 'not_found', 'One of those files no longer exists.');
    let conversationId = input.conversationId ?? null;
    if (conversationId) {
      const [conv] = await db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId))).limit(1);
      if (!conv) throw new HttpError(404, 'not_found', 'No such conversation.');
    } else {
      const [conv] = await db.insert(conversations).values({ userId, title: text.replace(/\s+/g, ' ').slice(0, 60) }).returning();
      conversationId = conv!.id;
    }
    // Stamped a millisecond apart so the two keep their order.
    const now = Date.now();
    const [asked] = await db.insert(messages).values({ conversationId, role: 'user', content: text, fileIds: attached.map((f) => f.id), createdAt: new Date(now) }).returning();
    const [said] = await db.insert(messages).values({ conversationId, role: 'assistant', content: STARTED_TEXT, createdAt: new Date(now + 1) }).returning();
    await db.insert(errands).values({ userId, conversationId, requestMessageId: asked!.id, messageId: said!.id, status: 'queued', webAsked: input.web ?? null, routineId: input.routineId ?? null });
    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
    void pump();
    return { conversationId, asked: asked!, said: said! };
  }
  ctx.errands.start = start;

  app.post('/errands', async (req): Promise<ErrandStarted> => {
    const user = await ctx.requireUser(req);
    const input = ErrandInput.parse(req.body);
    const { conversationId, asked, said } = await start(user.id, input);
    const [userMessage, message] = await toMessages(db, user.id, [asked, said]);
    return { conversationId, userMessage: userMessage!, message: message! };
  });

  app.get<{ Params: { id: string } }>('/errands/:id', async (req): Promise<Errand> => toErrand(await mine((await ctx.requireUser(req)).id, req.params.id)));

  app.post<{ Params: { id: string } }>('/errands/:id/start', async (req): Promise<Errand> => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    if (row.status !== 'offered') throw new HttpError(409, 'not_offered', 'That one is already under way or over.');
    const open = await db.select({ id: errands.id }).from(errands).where(and(eq(errands.userId, user.id), inArray(errands.status, ['queued', 'running'])));
    if (open.length >= ERRAND_LIMITS.waiting) throw new HttpError(409, 'too_many', `I am already working through ${open.length} things. Wait for one to finish, or stop one.`);
    const [started] = await db.update(errands).set({ status: 'queued' }).where(and(eq(errands.id, row.id), eq(errands.status, 'offered'))).returning();
    if (!started) throw new HttpError(409, 'not_offered', 'That one is already under way or over.');
    // The reply stops offering and says what is happening, which is also what she reads back later.
    await db.update(messages).set({ content: STARTED_TEXT }).where(eq(messages.id, row.messageId));
    void pump();
    return toErrand(started);
  });

  app.post<{ Params: { id: string } }>('/errands/:id/stop', async (req): Promise<Errand> => {
    const user = await ctx.requireUser(req);
    const row = await mine(user.id, req.params.id);
    if (!['offered', 'queued', 'running'].includes(row.status)) return toErrand(row);
    const [stopped] = await db.update(errands).set({ status: 'stopped', finishedAt: new Date() }).where(and(eq(errands.id, row.id), inArray(errands.status, ['offered', 'queued', 'running']))).returning();
    live.get(row.id)?.abort();
    return toErrand(stopped ?? (await mine(user.id, row.id)));
  });
}
