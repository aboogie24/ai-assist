import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routineKind, routineWhen } from '@ai-assist/core';
import { Classification } from './memory.ts';
import { isDay, isDue, settled, toRoutine, type RoutineRow } from './routines.ts';

const at = (date: string, minutes: number, weekday: number) => ({ date, minutes, weekday });

test('a routine runs on its days only', () => {
  assert.ok(isDay({ cadence: 'daily', weekday: null, at: '08:00' }, 0));
  assert.ok(!isDay({ cadence: 'weekdays', weekday: null, at: '08:00' }, 0));
  assert.ok(!isDay({ cadence: 'weekdays', weekday: null, at: '08:00' }, 6));
  assert.ok(isDay({ cadence: 'weekdays', weekday: null, at: '08:00' }, 3));
  assert.ok(isDay({ cadence: 'weekly', weekday: 5, at: '16:00' }, 5));
  assert.ok(!isDay({ cadence: 'weekly', weekday: 5, at: '16:00' }, 4));
});

test('it is due from its time until the late window closes, once a day', () => {
  const r = { cadence: 'daily' as const, weekday: null, at: '08:00', lastRunDay: null };
  assert.ok(!isDue(r, at('2026-12-14', 7 * 60 + 59, 1)));
  assert.ok(isDue(r, at('2026-12-14', 8 * 60, 1)));
  assert.ok(isDue(r, at('2026-12-14', 13 * 60, 1)), 'a server that was off in the morning still runs it');
  assert.ok(!isDue(r, at('2026-12-14', 14 * 60, 1)), 'but not once six hours have gone');
  assert.ok(!isDue({ ...r, lastRunDay: '2026-12-14' }, at('2026-12-14', 9 * 60, 1)));
  assert.ok(isDue({ ...r, lastRunDay: '2026-12-13' }, at('2026-12-14', 9 * 60, 1)));
});

test('saving one whose time has passed today does not set it off at once', () => {
  const r = { cadence: 'daily' as const, weekday: null, at: '08:00' };
  assert.equal(settled(r, at('2026-12-14', 9 * 60, 1)), '2026-12-14');
  assert.equal(settled(r, at('2026-12-14', 7 * 60, 1)), null);
  assert.ok(!isDue({ ...r, lastRunDay: settled(r, at('2026-12-14', 9 * 60, 1)) }, at('2026-12-14', 9 * 60 + 1, 1)));
});

test('a routine is shown without the bookkeeping, and only a weekly one has a day', () => {
  const row: RoutineRow = {
    id: 'r1', userId: 'u1', text: 'List what moved this week', cadence: 'weekdays', weekday: 3, at: '08:05', web: false, status: 'saved', enabled: true,
    messageId: 'm1', conversationId: null, lastRunDay: '2026-12-14', lastRunAt: null, problem: null, createdAt: new Date('2026-12-12T09:59:00Z'),
  };
  const shown = toRoutine(row);
  assert.equal(shown.weekday, null);
  assert.ok(!('userId' in shown) && !('lastRunDay' in shown) && !('messageId' in shown));
  assert.equal(toRoutine({ ...row, cadence: 'weekly', weekday: null }).weekday, 1);
});

test('when it runs reads plainly', () => {
  assert.equal(routineWhen({ cadence: 'weekdays', weekday: null, at: '08:00' }), 'Weekdays at 8:00');
  assert.equal(routineWhen({ cadence: 'daily', weekday: null, at: '18:30' }), 'Every day at 18:30');
  assert.equal(routineWhen({ cadence: 'weekly', weekday: 5, at: '16:05' }), 'Fridays at 16:05');
  assert.equal(routineKind(true), 'searches the web');
  assert.equal(routineKind(false), 'works with your things');
});

test('the router may name a routine, and a malformed one is dropped without losing the rest', () => {
  assert.equal(Classification.parse({ taskClass: 'general', web: false }).routine, undefined);
  assert.equal(Classification.parse({ taskClass: 'general', web: true, routine: { task: 'Check the forecast', cadence: 'daily', at: '07:00' } }).routine?.at, '07:00');
  const bad = Classification.parse({ taskClass: 'general', web: true, routine: { task: 'x', cadence: 'hourly', at: '7am' } });
  assert.equal(bad.routine, null);
  assert.equal(bad.web, true);
});
