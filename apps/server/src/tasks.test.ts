import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterDone, nextLocal, orderTasks, putOff, SaveTask, taskNudges, taskLine, tasksBlock, timesFor, toInstant, UpdateTask, wallTime } from './tasks.ts';

const NY = 'America/New_York';

test('a clock time in the owner\'s zone becomes the right instant, on both sides of a clock change', () => {
  assert.equal(toInstant('2026-12-11T09:00', NY).toISOString(), '2026-12-11T14:00:00.000Z');
  assert.equal(toInstant('2026-07-01T09:00', NY).toISOString(), '2026-07-01T13:00:00.000Z');
  assert.equal(toInstant('2026-12-11', NY).toISOString(), '2026-12-11T05:00:00.000Z');
  assert.equal(toInstant('2026-12-11T09:00', 'UTC').toISOString(), '2026-12-11T09:00:00.000Z');
  // 02:30 does not exist on the night the clocks go forward: it lands an hour later rather than failing.
  assert.equal(toInstant('2027-03-14T02:30', NY).toISOString(), '2027-03-14T07:30:00.000Z');
  assert.equal(wallTime(new Date('2026-12-11T14:00:00Z'), NY), '2026-12-11T09:00');
  assert.equal(wallTime(new Date('2026-12-11T14:00:00Z'), 'Not/AZone'), '2026-12-11T14:00');
});

test('with no reminder given, a timed task is raised at its time and a day at nine that morning', () => {
  const timed = timesFor({ due: '2026-12-11T15:30' }, NY);
  assert.equal(timed.allDay, false);
  assert.equal(timed.remindAt?.toISOString(), timed.dueAt?.toISOString());
  const day = timesFor({ due: '2026-12-11' }, NY);
  assert.equal(day.allDay, true);
  assert.equal(day.remindAt?.toISOString(), '2026-12-11T14:00:00.000Z');
  assert.equal(timesFor({ due: '2026-12-11T15:30', remind: '2026-12-10T18:00' }, NY).remindAt?.toISOString(), '2026-12-10T23:00:00.000Z');
  assert.deepEqual(timesFor({}, NY), { dueAt: null, allDay: false, remindAt: null });
  assert.equal(timesFor({ remind: '2026-12-10T18:00' }, NY).dueAt, null);
});

test('a repeat keeps its clock time, and the 31st lands on the last day of a short month', () => {
  assert.equal(nextLocal('2026-12-31T09:00', 'daily'), '2027-01-01T09:00');
  assert.equal(nextLocal('2026-12-28', 'weekly'), '2027-01-04');
  assert.equal(nextLocal('2027-01-31T09:00', 'monthly'), '2027-02-28T09:00');
  assert.equal(nextLocal('2026-12-11T09:00', 'none'), '2026-12-11T09:00');
});

test('a finished repeating task moves to its next time after now, keeping the reminder\'s lead', () => {
  const due = toInstant('2026-12-07T09:00', NY);
  const task = { dueAt: due, allDay: false, remindAt: new Date(due.getTime() - 3_600_000), repeat: 'weekly' as const };
  // Finished nine days late: it goes to the 21st, not back to the 14th that has already passed.
  const next = afterDone(task, new Date('2026-12-16T12:00:00Z'), NY);
  assert.equal(next?.dueAt?.toISOString(), toInstant('2026-12-21T09:00', NY).toISOString());
  assert.equal(next?.remindAt?.toISOString(), toInstant('2026-12-21T08:00', NY).toISOString());
  // Finished the day before it was due: this week's is done, so it goes to next week's.
  assert.equal(afterDone(task, new Date('2026-12-06T12:00:00Z'), NY)?.dueAt?.toISOString(), toInstant('2026-12-14T09:00', NY).toISOString());
  assert.equal(afterDone({ ...task, repeat: 'none' }, new Date(), NY), null);
  assert.equal(afterDone({ dueAt: null, allDay: false, remindAt: null, repeat: 'daily' }, new Date(), NY), null);
  // A daily task across the clock change still comes at nine.
  const daily = afterDone({ dueAt: toInstant('2027-03-13T09:00', NY), allDay: false, remindAt: null, repeat: 'daily' }, toInstant('2027-03-13T10:00', NY), NY);
  assert.equal(wallTime(daily!.dueAt!, NY), '2027-03-14T09:00');
});

test('the list she reads puts overdue first, marks it, and never shows more than it is given', () => {
  const now = toInstant('2026-12-10T12:00', NY);
  const base = { allDay: false, remindAt: null, repeat: 'none' as const, snoozedUntil: null };
  const tasks = orderTasks([
    { ...base, id: 'cccccccc-0000-4000-8000-000000000000', text: 'No date', dueAt: null },
    { ...base, id: 'bbbbbbbb-0000-4000-8000-000000000000', text: 'Tomorrow', dueAt: toInstant('2026-12-11T09:00', NY), remindAt: toInstant('2026-12-11T09:00', NY) },
    { ...base, id: 'aaaaaaaa-0000-4000-8000-000000000000', text: 'Late', dueAt: toInstant('2026-12-09', NY), allDay: true, repeat: 'weekly' as const },
  ]);
  assert.deepEqual(tasks.map((t) => t.text), ['Late', 'Tomorrow', 'No date']);
  assert.equal(taskLine(tasks[0]!, now, NY), '- [aaaaaaaa] Late (OVERDUE, was due 2026-12-09; repeats weekly)');
  assert.equal(taskLine(tasks[1]!, now, NY), '- [bbbbbbbb] Tomorrow (due 2026-12-11 09:00)');
  // Due today with no time is not overdue until the day is over.
  assert.match(taskLine({ ...base, id: 'dddddddd', text: 'Today', dueAt: toInstant('2026-12-10', NY), allDay: true }, now, NY), /\(due 2026-12-10\)$/);
  const block = tasksBlock({ tasks, more: 2, withheldPrivate: 1, canChange: true, now, zone: NY });
  assert.match(block, /save_task/);
  assert.match(block, /…and 2 more not shown\./);
  assert.match(block, /1 private task is on the list and not shown/);
  const readOnly = tasksBlock({ tasks: [], more: 0, withheldPrivate: 0, canChange: false, now, zone: NY });
  assert.doesNotMatch(readOnly, /save_task/);
  assert.match(readOnly, /no open tasks/);
});

test('the tools refuse input that says nothing or contradicts itself', () => {
  assert.equal(SaveTask.safeParse({ text: 'Call the bank', due: '2026-12-11T09:00', repeat: 'weekly' }).success, true);
  assert.equal(SaveTask.safeParse({ text: ' ' }).success, false);
  assert.match(SaveTask.safeParse({ text: 'x', due: 'Friday' }).error?.issues[0]?.message ?? '', /YYYY-MM-DD/);
  assert.equal(SaveTask.safeParse({ text: 'x', due: '2026-12-11T25:00' }).success, false);
  assert.equal(UpdateTask.safeParse({ task: 'aaaaaaaa', done: true }).success, true);
  assert.equal(UpdateTask.safeParse({ task: 'aaaaaaaa', due: 'none' }).success, true);
  assert.equal(UpdateTask.safeParse({ task: 'aaaaaaaa' }).success, false);
  assert.equal(UpdateTask.safeParse({ task: 'aaaaaaaa', done: true, drop: true }).success, false);
});

test('a reminder is raised once its time comes, once per time, and a private one without its words', () => {
  const at = toInstant('2026-12-11T09:00', NY);
  const base = { sensitivity: 'normal' as const, dueAt: at, allDay: false, remindAt: at, snoozedUntil: null };
  const tasks = [
    { ...base, id: 'a', text: 'Call the bank' },
    { ...base, id: 'b', text: 'Ask the doctor about results', sensitivity: 'private' as const, remindAt: new Date(at.getTime() - 60_000) },
    { ...base, id: 'c', text: 'No reminder', remindAt: null },
  ];
  assert.deepEqual(taskNudges(tasks, new Date(at.getTime() - 120_000), NY), []);
  const raised = taskNudges(tasks, new Date(at.getTime() + 30_000), NY);
  assert.deepEqual(raised.map((n) => n.taskId), ['b', 'a']);
  assert.deepEqual(raised[1], { kind: 'due', title: 'Reminder: Call the bank', text: 'Due 2026-12-11 at 09:00', dedupeKey: 'task:a:2026-12-11T14:00', taskId: 'a' });
  assert.equal(raised[0]!.title, 'A private reminder');
  assert.doesNotMatch(JSON.stringify(raised[0]), /doctor/);
  // More than a day late it is left to the list and the brief.
  assert.deepEqual(taskNudges(tasks, new Date(at.getTime() + 25 * 3_600_000), NY), []);
});

test('a task put off is quiet until then and raised again under a new key', () => {
  const at = toInstant('2026-12-11T09:00', NY);
  const now = new Date(at.getTime() + 10 * 60_000);
  const until = putOff('hour', now, NY);
  const task = { id: 'a', text: 'Call the bank', sensitivity: 'normal' as const, dueAt: at, allDay: false, remindAt: at, snoozedUntil: until };
  assert.deepEqual(taskNudges([task], now, NY), []);
  const again = taskNudges([task], new Date(until.getTime() + 1000), NY);
  assert.equal(again.length, 1);
  assert.notEqual(again[0]!.dedupeKey, 'task:a:2026-12-11T14:00');
  assert.equal(wallTime(putOff('tomorrow', toInstant('2026-12-31T22:15', NY), NY), NY), '2027-01-01T09:00');
});

test('she is told when reminders are off, and what a brief and a review say about tasks', () => {
  const now = toInstant('2026-12-10T12:00', NY);
  const off = tasksBlock({ tasks: [], more: 0, withheldPrivate: 0, canChange: true, now, zone: NY, remindersOn: false });
  assert.match(off, /cannot raise reminders/);
  assert.doesNotMatch(tasksBlock({ tasks: [], more: 0, withheldPrivate: 0, canChange: true, now, zone: NY, remindersOn: true }), /cannot raise reminders/);
  assert.match(tasksBlock({ tasks: [], more: 0, withheldPrivate: 0, canChange: false, now, zone: NY, kind: 'brief' }), /overdue and which are due today/);
  const review = tasksBlock({ tasks: [], more: 0, withheldPrivate: 0, canChange: false, now, zone: NY, kind: 'review', finished: ['Renew the car tag'] });
  assert.match(review, /Finished in the last week:\n- Renew the car tag/);
});
