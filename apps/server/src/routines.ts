import { ROUTINE_OFFER_TEXT, ROUTINE_SAVED_TEXT, type Routine } from '@ai-assist/core';
import { z } from 'zod';
import type { routines } from './db/schema.ts';
import { isTime, toMinutes, type LocalTime } from './proactive.ts';

// Routines: something she does again and again at a set time. A routine holds only what to do and when; each run
// is an errand, so it keeps an errand's rules and adds none: web or the owner's own things, never both, private
// memories held back, and nothing changed without the owner confirming it afterwards.

export type RoutineRow = typeof routines.$inferSelect;

export const OFFER_TEXT = ROUTINE_OFFER_TEXT;
export const SAVED_TEXT = ROUTINE_SAVED_TEXT;

export const BUDGET_PROBLEM = 'Skipped the last run: the monthly budget is used up.';
export const NO_MODEL_PROBLEM = 'Skipped the last run: no model is connected.';
export const START_PROBLEM = 'The last run could not be started.';
/** Sent when a run did not happen. Why is on the routine itself; Apple can read a title. */
export const SKIPPED_TITLE = 'One of your routines did not run. Open Routines to see why.';

export const toRoutine = (r: RoutineRow): Routine => ({
  id: r.id,
  text: r.text,
  cadence: r.cadence,
  weekday: r.cadence === 'weekly' ? (r.weekday ?? 1) : null,
  at: r.at,
  web: r.web,
  status: r.status,
  enabled: r.enabled,
  conversationId: r.conversationId,
  lastRunAt: r.lastRunAt?.toISOString() ?? null,
  problem: r.problem,
  createdAt: r.createdAt.toISOString(),
});

type When = Pick<RoutineRow, 'cadence' | 'weekday' | 'at'>;

/** Whether today is one of its days where the owner is. */
export const isDay = (r: When, weekday: number) => (r.cadence === 'daily' ? true : r.cadence === 'weekdays' ? weekday >= 1 && weekday <= 5 : weekday === (r.weekday ?? 1));

/**
 * True when it should run now: one of its days, from its time until the late window closes, and not yet run today.
 * A server that was off at 08:00 still runs it at 10:00, but not in the evening.
 */
export const isDue = (r: When & Pick<RoutineRow, 'lastRunDay'>, local: LocalTime) => isDay(r, local.weekday) && isTime(local.minutes, r.at) && r.lastRunDay !== local.date;

/**
 * What "already run today" should say after it is made or its time is changed: today's date if its time has
 * already passed, so that saving an 08:00 routine at 09:00 does not set it off at once; nothing otherwise.
 */
export const settled = (r: When, local: LocalTime): string | null => (local.minutes >= toMinutes(r.at) ? local.date : null);

/** What the router may say about a message that asks for something on a schedule. */
export const RoutineAsk = z.object({
  /** What to do each time, as an instruction, without the words about when. */
  task: z.string().min(1).max(2000),
  cadence: z.enum(['daily', 'weekdays', 'weekly']),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});
export type RoutineAsk = z.infer<typeof RoutineAsk>;

export const ROUTINE_CLASSIFY = `Also say whether the message asks for something to be done again and again on a schedule: "every morning at 7 tell me...", "each Friday afternoon list...", "on weekdays check...". If it does, "routine" is an object with: "task", what to do each time, written as an instruction and without the words about when; "cadence", one of "daily", "weekdays" or "weekly"; "weekday", for "weekly" only, 0 for Sunday to 6 for Saturday; and "at", the time as 24-hour "HH:MM", using "08:00" for a morning with no time given, "13:00" for an afternoon, "18:00" for an evening, and "08:00" when no time is given at all. Anything else has no "routine": a single reminder or a one-off request ("remind me tomorrow", "check this on Friday") is not one, a schedule this cannot express (hourly, monthly, every other day) is not one, and neither is a question about routines.`;
