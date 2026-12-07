import { TASK_LIMITS, TaskInput, TaskPatch, type Task, type TasksPage } from '@ai-assist/core';
import { and, desc, eq, gt, inArray, isNotNull, sql as raw } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { tasks } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { finalSensitivity } from './memory.ts';
import { afterDone, inputProblem, orderTasks, putOff, taskNudges, SAVE_TASK, SaveTask, saveTaskTool, taskLine, taskRef, tasksBlock, TASKS_IN_REPLY, timesFor, toInstant, UPDATE_TASK, UpdateTask, updateTaskTool, wallTime } from './tasks.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type TaskRow = typeof tasks.$inferSelect;
type TaskSet = Partial<typeof tasks.$inferInsert>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toTask = (t: TaskRow): Task => ({
  id: t.id,
  text: t.text,
  sensitivity: t.sensitivity,
  dueAt: iso(t.dueAt),
  allDay: t.allDay,
  remindAt: iso(t.remindAt),
  repeat: t.repeat,
  state: t.state,
  snoozedUntil: iso(t.snoozedUntil),
  source: t.source,
  doneAt: iso(t.doneAt),
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

/** Her own task list: the owner's by hand through these routes, and hers to keep in a conversation. */
export function taskRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  const openRows = (userId: string) => db.select().from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.state, 'open')));
  const openCount = async (userId: string) => Number((await db.select({ n: raw<number>`count(*)` }).from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.state, 'open'))))[0]?.n ?? 0);

  async function page(userId: string, state: 'open' | 'done' | 'all' = 'open'): Promise<TasksPage> {
    const rows =
      state === 'open'
        ? orderTasks(await openRows(userId))
        : await db
            .select()
            .from(tasks)
            .where(and(eq(tasks.userId, userId), state === 'done' ? inArray(tasks.state, ['done', 'dropped']) : undefined))
            .orderBy(desc(tasks.updatedAt))
            .limit(500);
    return { tasks: rows.map(toTask), limits: { ...TASK_LIMITS } };
  }

  /** Marks a task finished. One that repeats stays open and moves to its next time. */
  function finish(row: TaskRow, now: Date, zone: string): TaskSet {
    const next = afterDone(row, now, zone);
    return next ? { ...next, doneAt: now, snoozedUntil: null } : { state: 'done', doneAt: now, snoozedUntil: null };
  }

  app.get<{ Querystring: { state?: string } }>('/tasks', async (req): Promise<TasksPage> => {
    const user = await ctx.requireUser(req);
    const state = req.query.state === 'done' || req.query.state === 'all' ? req.query.state : 'open';
    return page(user.id, state);
  });

  app.post('/tasks', async (req): Promise<TasksPage> => {
    const user = await ctx.requireUser(req);
    const input = TaskInput.parse(req.body);
    if ((await openCount(user.id)) >= TASK_LIMITS.open) throw new HttpError(400, 'too_many', `You already have ${TASK_LIMITS.open} open tasks, the most I keep. Finish or drop some first.`);
    const dueAt = input.dueAt ? new Date(input.dueAt) : null;
    await db.insert(tasks).values({
      userId: user.id,
      text: input.text,
      sensitivity: finalSensitivity(input.text, 'You', input.private ? 'private' : 'normal'),
      dueAt,
      allDay: Boolean(dueAt && input.allDay),
      // Left unsaid, the reminder is at the due time, or at nine that morning for a day with no time.
      remindAt: input.remindAt === undefined ? (dueAt ? timesFor({ due: input.allDay ? wallTime(dueAt, user.timezone).slice(0, 10) : wallTime(dueAt, user.timezone) }, user.timezone).remindAt : null) : input.remindAt ? new Date(input.remindAt) : null,
      repeat: input.repeat ?? 'none',
      source: 'hand',
    });
    return page(user.id);
  });

  app.patch<{ Params: { id: string } }>('/tasks/:id', async (req): Promise<TasksPage> => {
    const user = await ctx.requireUser(req);
    if (!UUID.test(req.params.id)) throw new HttpError(404, 'not_found', 'No such task.');
    const patch = TaskPatch.parse(req.body);
    const [row] = await db.select().from(tasks).where(and(eq(tasks.userId, user.id), eq(tasks.id, req.params.id))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such task.');
    const now = new Date();
    const set: TaskSet = { updatedAt: now };
    if (patch.text !== undefined) set.text = patch.text;
    // The owner may mark a task private or normal by hand; wording alone never takes a private mark off.
    if (patch.private !== undefined) set.sensitivity = patch.private ? 'private' : 'normal';
    else if (patch.text !== undefined && row.sensitivity === 'normal') set.sensitivity = finalSensitivity(patch.text, 'You', 'normal');
    if (patch.dueAt !== undefined) {
      set.dueAt = patch.dueAt ? new Date(patch.dueAt) : null;
      if (!patch.dueAt) set.allDay = false;
    }
    if (patch.allDay !== undefined) set.allDay = patch.allDay && Boolean(set.dueAt ?? (patch.dueAt === undefined ? row.dueAt : null));
    if (patch.remindAt !== undefined) set.remindAt = patch.remindAt ? new Date(patch.remindAt) : null;
    if (patch.repeat !== undefined) set.repeat = patch.repeat;
    if (patch.snoozedUntil !== undefined) set.snoozedUntil = patch.snoozedUntil ? new Date(patch.snoozedUntil) : null;
    if (patch.state === 'done' && row.state === 'open') Object.assign(set, finish({ ...row, ...set } as TaskRow, now, user.timezone));
    else if (patch.state === 'dropped') Object.assign(set, { state: 'dropped', snoozedUntil: null });
    else if (patch.state === 'open' && row.state !== 'open') {
      if ((await openCount(user.id)) >= TASK_LIMITS.open) throw new HttpError(400, 'too_many', `You already have ${TASK_LIMITS.open} open tasks, the most I keep.`);
      Object.assign(set, { state: 'open', doneAt: null });
    }
    await db.update(tasks).set(set).where(eq(tasks.id, row.id));
    return page(user.id);
  });

  app.delete<{ Params: { id: string } }>('/tasks/:id', async (req): Promise<TasksPage> => {
    const user = await ctx.requireUser(req);
    if (!UUID.test(req.params.id)) throw new HttpError(404, 'not_found', 'No such task.');
    await db.delete(tasks).where(and(eq(tasks.userId, user.id), eq(tasks.id, req.params.id)));
    return page(user.id);
  });

  ctx.tasks = {
    async forReply(userId, opts) {
      const now = new Date();
      const zone = opts.zone;
      let rows = orderTasks(await openRows(userId));
      // A private task goes to the model only when the owner allowed private things for this message, or when it
      // was saved from a message that is already in front of the model.
      const visible = (t: TaskRow) => t.sensitivity === 'normal' || opts.privateOk || (t.sourceMessageId !== null && opts.inHistory.has(t.sourceMessageId));
      // A review also says what was finished this week. Private ones follow the same rule as the open list.
      const finished =
        opts.kind === 'review'
          ? (await db.select().from(tasks).where(and(eq(tasks.userId, userId), isNotNull(tasks.doneAt), gt(tasks.doneAt, new Date(now.getTime() - 7 * 86_400_000)))).orderBy(desc(tasks.doneAt)).limit(40)).filter(visible).map((t) => t.text)
          : undefined;
      const changed: string[] = [];
      const says = (t: TaskRow) => taskLine(t, now, zone).slice(2);

      const find = async (code: string): Promise<TaskRow | string> => {
        const ref = code.replace(/[[\]\s]/g, '').toLowerCase();
        const mine = await db.select().from(tasks).where(eq(tasks.userId, userId)).orderBy(desc(tasks.updatedAt)).limit(2000);
        const hits = mine.filter((t) => visible(t) && (t.id === ref || (ref.length >= 6 && t.id.startsWith(ref))));
        if (hits.length === 1) return hits[0]!;
        return hits.length ? 'That code fits more than one task. Use the whole code from the list.' : `There is no task with the code "${code}". Use a code from the list you were given.`;
      };

      return {
        tools: opts.canChange ? [saveTaskTool, updateTaskTool] : [],
        prompt: tasksBlock({ tasks: rows.filter(visible).slice(0, TASKS_IN_REPLY), more: Math.max(0, rows.filter(visible).length - TASKS_IN_REPLY), withheldPrivate: rows.filter((t) => !visible(t)).length, canChange: opts.canChange, now, zone, remindersOn: opts.remindersOn, kind: opts.kind, finished }),
        async onTool(call) {
          if (call.name !== SAVE_TASK && call.name !== UPDATE_TASK) return null;
          if (!opts.canChange) return { text: 'Not done: the task list cannot be changed from this kind of reply.', isError: true };
          try {
            if (call.name === SAVE_TASK) {
              const read = SaveTask.safeParse(call.input);
              if (!read.success) return { text: `Not saved: ${inputProblem(read.error)}.`, isError: true };
              if ((await openCount(userId)) >= TASK_LIMITS.open) return { text: `Not saved: they already have ${TASK_LIMITS.open} open tasks, the most the list keeps. Tell them, and offer to finish or drop some.`, isError: true };
              const same = rows.find((t) => t.text.trim().toLowerCase() === read.data.text.toLowerCase());
              if (same && visible(same)) return { text: `Not saved: that is already on the list as [${taskRef(same.id)}]. To change it, use ${UPDATE_TASK}.`, isError: true };
              const [made] = await db
                .insert(tasks)
                .values({ userId, text: read.data.text, sensitivity: finalSensitivity(read.data.text, 'You', read.data.private ? 'private' : 'normal'), ...timesFor(read.data, zone), repeat: read.data.repeat ?? 'none', source: 'chat', sourceMessageId: opts.messageId })
                .returning();
              rows = orderTasks([...rows, made!]);
              changed.push(SAVE_TASK);
              opts.onStep?.(SAVE_TASK);
              const past = made!.remindAt && made!.remindAt.getTime() < now.getTime() ? ' Its time has already passed, so check the date with them.' : '';
              return { text: `Saved: ${says(made!)}.${made!.remindAt ? '' : ' It has no reminder time, so it stays on the list without being raised.'}${past} Tell them what you saved.` };
            }
            const read = UpdateTask.safeParse(call.input);
            if (!read.success) return { text: `Not changed: ${inputProblem(read.error)}.`, isError: true };
            const u = read.data;
            const found = await find(u.task);
            if (typeof found === 'string') return { text: `Not changed: ${found}`, isError: true };
            const set: TaskSet = { updatedAt: now };
            if (u.text !== undefined) {
              set.text = u.text;
              if (found.sensitivity === 'normal') set.sensitivity = finalSensitivity(u.text, 'You', 'normal');
            }
            if (u.due !== undefined) {
              if (u.due === 'none') Object.assign(set, { dueAt: null, allDay: false });
              else {
                // A reminder left at its usual time moves with the due time; one set apart keeps its own.
                const usual = found.dueAt ? timesFor({ due: found.allDay ? wallTime(found.dueAt, zone).slice(0, 10) : wallTime(found.dueAt, zone) }, zone).remindAt : null;
                const tied = !found.remindAt || found.remindAt.getTime() === usual?.getTime();
                const times = timesFor({ due: u.due }, zone);
                Object.assign(set, { dueAt: times.dueAt, allDay: times.allDay, ...(tied ? { remindAt: times.remindAt } : {}) });
              }
            }
            if (u.remind !== undefined) set.remindAt = u.remind === 'none' ? null : toInstant(u.remind, zone);
            if (u.snooze !== undefined) set.snoozedUntil = toInstant(u.snooze, zone);
            if (u.repeat !== undefined) set.repeat = u.repeat;
            let what = 'Changed';
            if (u.done) {
              if (found.state !== 'open') return { text: `Not changed: that task is already ${found.state}.`, isError: true };
              const end = finish({ ...found, ...set } as TaskRow, now, zone);
              Object.assign(set, end);
              what = end.state === 'done' ? 'Marked done' : 'Marked done for this time; it repeats, so it has moved to its next time';
            } else if (u.drop) {
              Object.assign(set, { state: 'dropped', snoozedUntil: null });
              what = 'Dropped from the list';
            } else if (u.reopen) {
              if (found.state === 'open') return { text: 'Not changed: that task is already open.', isError: true };
              if ((await openCount(userId)) >= TASK_LIMITS.open) return { text: `Not changed: they already have ${TASK_LIMITS.open} open tasks.`, isError: true };
              Object.assign(set, { state: 'open', doneAt: null });
              what = 'Reopened';
            }
            const [now_] = await db.update(tasks).set(set).where(eq(tasks.id, found.id)).returning();
            rows = orderTasks([...rows.filter((t) => t.id !== found.id), ...(now_!.state === 'open' ? [now_!] : [])]);
            changed.push(UPDATE_TASK);
            opts.onStep?.(UPDATE_TASK);
            return { text: `${what}: ${says(now_!)}. Tell them what changed.` };
          } catch {
            return { text: 'Not done: the task list could not be changed just now. Tell them it was not saved.', isError: true };
          }
        },
        used: () => changed,
      };
    },

    async due(userId, now, zone) {
      const rows = await db.select().from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.state, 'open'), isNotNull(tasks.remindAt), gt(tasks.remindAt, new Date(now.getTime() - 60 * 86_400_000)))).limit(TASK_LIMITS.open);
      return taskNudges(rows, now, zone);
    },

    async answer(userId, taskId, answer, zone) {
      const [row] = await db.select().from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId))).limit(1);
      if (!row || row.state !== 'open') return false;
      const now = new Date();
      await db.update(tasks).set(answer === 'done' ? { ...finish(row, now, zone), updatedAt: now } : { snoozedUntil: putOff(answer, now, zone), updatedAt: now }).where(eq(tasks.id, row.id));
      return true;
    },
  };
}
