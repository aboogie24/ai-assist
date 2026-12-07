import type { TaskRepeat } from '@ai-assist/core';
import { TASK_LIMITS } from '@ai-assist/core';
import type { ClientTool } from '@ai-assist/router';
import { z } from 'zod';
import { isTimezone } from './proactive.ts';

// Her own task list, with no database in it: times where the owner is, what a repeat moves to, the two tools she
// has for it in a conversation, and what she is told about the list in every reply.

const LocalDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, 'Use YYYY-MM-DDTHH:MM.');
const When = z.string().regex(/^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/, 'Use YYYY-MM-DDTHH:MM, or YYYY-MM-DD for a day with no time.');
const WhenOrNone = z.string().regex(/^(none|\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?)$/, 'Use YYYY-MM-DDTHH:MM, YYYY-MM-DD for a day with no time, or "none".');
const TimeOrNone = z.string().regex(/^(none|\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d)$/, 'Use YYYY-MM-DDTHH:MM, or "none".');
const Repeat = z.enum(['none', 'daily', 'weekly', 'monthly']);

/** A day with no time is brought up at this hour. */
export const ALL_DAY_REMIND = '09:00';
/** A reminder nobody saw is not raised more than this long after its time; it is still on the list and in the brief. */
export const REMIND_WINDOW_MIN = 24 * 60;
/** The most open tasks she is shown in one reply. The rest are counted. */
export const TASKS_IN_REPLY = 40;

export const SAVE_TASK = 'save_task';
export const UPDATE_TASK = 'update_task';

export const SaveTask = z.object({
  text: z.string().trim().min(1).max(TASK_LIMITS.text),
  due: When.optional(),
  remind: LocalDateTime.optional(),
  repeat: Repeat.optional(),
  private: z.boolean().optional(),
});
export type SaveTask = z.infer<typeof SaveTask>;

export const UpdateTask = z
  .object({
    task: z.string().trim().min(1).max(60),
    done: z.literal(true).optional(),
    drop: z.literal(true).optional(),
    reopen: z.literal(true).optional(),
    text: z.string().trim().min(1).max(TASK_LIMITS.text).optional(),
    due: WhenOrNone.optional(),
    remind: TimeOrNone.optional(),
    snooze: LocalDateTime.optional(),
    repeat: Repeat.optional(),
  })
  .refine((u) => [u.done, u.drop, u.reopen].filter(Boolean).length <= 1, { message: 'Choose one of done, drop and reopen.' })
  .refine((u) => Object.keys(u).length > 1, { message: 'Say what to change.' });
export type UpdateTask = z.infer<typeof UpdateTask>;

/** The clock where the owner is, as "YYYY-MM-DDTHH:MM". An unknown zone is read as UTC. */
export function wallTime(at: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: isTimezone(zone) ? zone : 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/**
 * The instant a clock time in the owner's zone names. A time the clocks skip in spring comes out an hour later,
 * and one that happens twice in autumn is taken as the first.
 */
export function toInstant(local: string, zone: string): Date {
  const asUtc = (s: string) => Date.parse(`${s.length === 10 ? `${s}T00:00` : s}:00Z`);
  const want = asUtc(local);
  let guess = want;
  // The offset at the guess moves the guess; twice settles it on either side of a clock change.
  for (let i = 0; i < 3; i += 1) {
    const shown = asUtc(wallTime(new Date(guess), zone));
    if (shown === want) break;
    guess += want - shown;
  }
  return new Date(guess);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The same clock time one repeat later. A monthly task on the 31st lands on the last day of a shorter month. */
export function nextLocal(local: string, repeat: TaskRepeat): string {
  if (repeat === 'none') return local;
  const [date, time] = local.split('T') as [string, string | undefined];
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  let next: Date;
  if (repeat === 'monthly') {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    next = new Date(Date.UTC(y, m, Math.min(d, last)));
  } else {
    next = new Date(Date.UTC(y, m - 1, d + (repeat === 'daily' ? 1 : 7)));
  }
  const out = `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
  return time ? `${out}T${time}` : out;
}

export interface TaskTimes {
  dueAt: Date | null;
  allDay: boolean;
  remindAt: Date | null;
}

/**
 * When a task is due and when she brings it up, from what was said. With no reminder given, a task with a time
 * is raised at that time and a task with only a day at nine that morning.
 */
export function timesFor(input: { due?: string; remind?: string }, zone: string): TaskTimes {
  const allDay = input.due !== undefined && input.due.length === 10;
  const dueAt = input.due ? toInstant(input.due, zone) : null;
  const remindAt = input.remind ? toInstant(input.remind, zone) : input.due ? (allDay ? toInstant(`${input.due}T${ALL_DAY_REMIND}`, zone) : dueAt) : null;
  return { dueAt, allDay, remindAt };
}

/**
 * Where a repeating task goes when it is finished: its next time that is still ahead, so one finished late does
 * not come straight back and one finished early skips the time just done. The reminder keeps its distance from the due time.
 */
export function afterDone(task: { dueAt: Date | null; allDay: boolean; remindAt: Date | null; repeat: TaskRepeat }, now: Date, zone: string): TaskTimes | null {
  const anchor = task.dueAt ?? task.remindAt;
  if (task.repeat === 'none' || !anchor) return null;
  let local = task.allDay ? wallTime(anchor, zone).slice(0, 10) : wallTime(anchor, zone);
  let next = anchor;
  // Always on by one, so a task finished ahead of time does not come back for the time just done.
  for (let i = 0; i < 400 && (i === 0 || next.getTime() <= now.getTime()); i += 1) {
    local = nextLocal(local, task.repeat);
    next = toInstant(local, zone);
  }
  if (next.getTime() <= now.getTime()) return null;
  const lead = task.dueAt && task.remindAt ? task.dueAt.getTime() - task.remindAt.getTime() : 0;
  if (!task.dueAt) return { dueAt: null, allDay: false, remindAt: next };
  return { dueAt: next, allDay: task.allDay, remindAt: task.remindAt ? new Date(next.getTime() - lead) : null };
}

export interface TaskLine {
  id: string;
  text: string;
  dueAt: Date | null;
  allDay: boolean;
  remindAt: Date | null;
  repeat: TaskRepeat;
  snoozedUntil: Date | null;
}

/** Overdue and soonest first; tasks with no date after those, newest first as given. */
export function orderTasks<T extends { dueAt: Date | null; remindAt: Date | null }>(tasks: T[]): T[] {
  const at = (t: T) => (t.dueAt ?? t.remindAt)?.getTime() ?? Number.POSITIVE_INFINITY;
  return [...tasks].sort((a, b) => at(a) - at(b));
}

/** The short name she uses for a task: the start of its id. */
export const taskRef = (id: string) => id.slice(0, 8);

/** One task as she reads it: `[ref] text (due …; reminder …; repeats …)`. */
export function taskLine(t: TaskLine, now: Date, zone: string): string {
  const notes: string[] = [];
  if (t.dueAt) {
    const due = wallTime(t.dueAt, zone);
    const late = t.allDay ? due.slice(0, 10) < wallTime(now, zone).slice(0, 10) : t.dueAt.getTime() < now.getTime();
    notes.push(`${late ? 'OVERDUE, was due' : 'due'} ${t.allDay ? due.slice(0, 10) : due.replace('T', ' ')}`);
  }
  if (t.remindAt && (!t.dueAt || t.remindAt.getTime() !== t.dueAt.getTime())) notes.push(`reminder ${wallTime(t.remindAt, zone).replace('T', ' ')}`);
  if (t.snoozedUntil && t.snoozedUntil.getTime() > now.getTime()) notes.push(`put off until ${wallTime(t.snoozedUntil, zone).replace('T', ' ')}`);
  if (t.repeat !== 'none') notes.push(`repeats ${t.repeat}`);
  return `- [${taskRef(t.id)}] ${t.text}${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

/**
 * What she is told about the task list. `canChange` is false in a reply that reads the web or that nobody is
 * present for: she can see the list there and say what is on it, and nothing more.
 */
export function tasksBlock(input: { tasks: TaskLine[]; more: number; withheldPrivate: number; canChange: boolean; now: Date; zone: string; remindersOn?: boolean; kind?: 'brief' | 'review'; finished?: string[] }): string {
  const lines = input.tasks.map((t) => taskLine(t, input.now, input.zone));
  const list = lines.length
    ? `Their open tasks, soonest first (times are theirs, ${input.zone}):\n${lines.join('\n')}${input.more ? `\n…and ${input.more} more not shown.` : ''}`
    : 'They have no open tasks on the list.';
  const held = input.withheldPrivate ? `\n${input.withheldPrivate} private task${input.withheldPrivate === 1 ? ' is' : 's are'} on the list and not shown to you here; say so if they ask what is on it.` : '';
  const how = input.canChange
    ? `You keep a task list for them. It is yours: saving to it changes nothing outside, so do it at once and without a card.
- When they ask to be reminded of something, or tell you to put something on their list, call ${SAVE_TASK}. Work out the date and time from what they said and the current time; leave "due" out if they gave none. Do not ask them to confirm first.
- When they say something on the list is finished, no longer needed, or should move, call ${UPDATE_TASK} with the task's code in square brackets. Never show them the code.
- After the tool answers, tell them in a line what you saved or changed, with the day and time in words. If you got it wrong they can say so and you fix it with ${UPDATE_TASK}.
- Only save what they asked for. Something they merely mention they might do is not a task; you may offer to add it.
- A reminder is something you raise yourself at its time. A calendar event or a card on a board is different and still needs their confirmation.
- Use the list to answer what they have to do, and mention a task that is overdue or due today when it bears on what they are asking.`
    : 'You can read their task list here but not change it. If they ask you to add or change a task, say you can do that in an ordinary reply.';
  const off = input.canChange && input.remindersOn === false ? '\nRight now you cannot raise reminders: "On her own" is switched off under Me. Tasks are still saved. When you save one with a time, say that it will not be raised until that is switched on.' : '';
  const done = input.finished?.length ? `\n\nFinished in the last week:\n${input.finished.map((t) => `- ${t}`).join('\n')}` : '';
  const scheduled =
    input.kind === 'brief'
      ? '\nIn this brief, say which tasks are overdue and which are due today, in a line or two. Leave the rest of the list out.'
      : input.kind === 'review'
        ? '\nIn this review, say which tasks were finished this week and which have slipped past their time.'
        : '';
  return `${how}${off}${scheduled}\n\n${list}${held}${done}`;
}

export const saveTaskTool: ClientTool = {
  name: SAVE_TASK,
  description: 'Puts a task or reminder on the owner\'s list, at once. Use when they ask to be reminded of something or to have something added to their list.',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: `What is to be done, in their words, as a short imperative ("Call the bank about the card"). At most ${TASK_LIMITS.text} characters.` },
      due: { type: 'string', description: 'When it is due, in their time: "YYYY-MM-DDTHH:MM", or "YYYY-MM-DD" for a day with no time. Leave out if they gave no date.' },
      remind: { type: 'string', description: 'When to bring it up, "YYYY-MM-DDTHH:MM" in their time, if that differs from when it is due. Left out: at the due time, or at nine in the morning for a day with no time.' },
      repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'], description: 'How it repeats. Left out: it does not.' },
      private: { type: 'boolean', description: 'True for something sensitive: health, money, family or legal matters.' },
    },
    required: ['text'],
  },
};

export const updateTaskTool: ClientTool = {
  name: UPDATE_TASK,
  description: 'Changes one task on the owner\'s list, at once: marks it done, drops it, reopens it, rewords it, moves it or puts it off.',
  inputSchema: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'The task\'s code from the list, the letters and digits in square brackets.' },
      done: { type: 'boolean', description: 'True: it is finished. A repeating task moves to its next time.' },
      drop: { type: 'boolean', description: 'True: it is no longer wanted. Also how a task saved by mistake is undone.' },
      reopen: { type: 'boolean', description: 'True: it was marked done or dropped by mistake.' },
      text: { type: 'string', description: 'New wording.' },
      due: { type: 'string', description: 'New due time, "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" in their time, or "none" to take the date off.' },
      remind: { type: 'string', description: 'New time to bring it up, "YYYY-MM-DDTHH:MM", or "none" for no reminder.' },
      snooze: { type: 'string', description: 'Put it off: do not bring it up before this time, "YYYY-MM-DDTHH:MM". The due time stays.' },
      repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'] },
    },
    required: ['task'],
  },
};

/** What a tool call got wrong, in words she can act on. */
export const inputProblem = (error: z.ZodError) => error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ').slice(0, 400);

export interface DueTask {
  id: string;
  text: string;
  sensitivity: 'normal' | 'private';
  dueAt: Date | null;
  allDay: boolean;
  remindAt: Date | null;
  snoozedUntil: Date | null;
}

export interface TaskNudge {
  kind: 'due';
  title: string;
  text: string;
  dedupeKey: string;
  taskId: string;
}

/**
 * The reminders whose time has come. A task is raised once for each time it is given: its reminder time, or the
 * time it was put off to. A private task is raised without its words, as a nudge is stored and shown in the open.
 */
export function taskNudges(tasks: DueTask[], now: Date, zone: string): TaskNudge[] {
  const out: (TaskNudge & { at: number })[] = [];
  for (const t of tasks) {
    if (!t.remindAt) continue;
    const at = t.snoozedUntil && t.snoozedUntil.getTime() > t.remindAt.getTime() ? t.snoozedUntil : t.remindAt;
    const late = (now.getTime() - at.getTime()) / 60_000;
    if (late < 0 || late > REMIND_WINDOW_MIN) continue;
    const hidden = t.sensitivity === 'private';
    const due = t.dueAt ? (t.allDay ? `Due ${wallTime(t.dueAt, zone).slice(0, 10)}` : `Due ${wallTime(t.dueAt, zone).replace('T', ' at ')}`) : 'On your task list';
    out.push({ kind: 'due', title: hidden ? 'A private reminder' : `Reminder: ${t.text.slice(0, 110)}`, text: hidden ? 'Open your tasks to see it.' : due, dedupeKey: `task:${t.id}:${at.toISOString().slice(0, 16)}`, taskId: t.id, at: at.getTime() });
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...n }) => n);
}

/** Where "put off" sends a reminder: an hour on, or nine tomorrow morning where the owner is. */
export function putOff(answer: 'hour' | 'tomorrow', now: Date, zone: string): Date {
  if (answer === 'hour') return new Date(now.getTime() + 3_600_000);
  return toInstant(`${nextLocal(wallTime(now, zone).slice(0, 10), 'daily')}T${ALL_DAY_REMIND}`, zone);
}
