import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueNudges, excerpt, isQuiet, isTime, isTimeOfDay, isTimezone, localTime, readChatStream } from './proactive.ts';

test('localTime gives the owner\'s date, minutes and weekday in their zone', () => {
  const at = new Date('2026-11-30T03:15:00Z');
  assert.deepEqual(localTime(at, 'America/New_York'), { date: '2026-11-29', minutes: 22 * 60 + 15, weekday: 0 });
  assert.deepEqual(localTime(at, 'UTC'), { date: '2026-11-30', minutes: 3 * 60 + 15, weekday: 1 });
  assert.deepEqual(localTime(new Date('2026-11-30T00:00:00Z'), 'UTC').minutes, 0);
  assert.deepEqual(localTime(at, 'Not/AZone'), localTime(at, 'UTC'));
  assert.ok(isTimezone('Europe/Lisbon') && !isTimezone('Not/AZone'));
});

test('quiet hours wrap past midnight', () => {
  assert.ok(isQuiet(23 * 60, '22:00', '07:00'));
  assert.ok(isQuiet(6 * 60 + 59, '22:00', '07:00'));
  assert.ok(!isQuiet(7 * 60, '22:00', '07:00'));
  assert.ok(!isQuiet(12 * 60, '22:00', '07:00'));
  assert.ok(isQuiet(13 * 60, '12:00', '14:00') && !isQuiet(14 * 60, '12:00', '14:00'));
  assert.ok(!isQuiet(3 * 60, '08:00', '08:00'));
});

test('a brief is due from its time until the late window closes', () => {
  assert.ok(!isTime(7 * 60 + 29, '07:30'));
  assert.ok(isTime(7 * 60 + 30, '07:30'));
  assert.ok(isTime(11 * 60, '07:30'));
  assert.ok(!isTime(14 * 60, '07:30'));
  assert.ok(isTimeOfDay('07:30') && isTimeOfDay('23:59') && !isTimeOfDay('7:30') && !isTimeOfDay('24:00') && !isTimeOfDay('07:60'));
});

test('dueNudges raises events about to start and cards due within a day, soonest first', () => {
  const now = new Date('2026-12-01T15:00:00Z');
  const inMin = (m: number) => new Date(now.getTime() + m * 60_000);
  const item = (id: string, kind: 'card' | 'event' | 'note', dueAt: Date | null, done = false) => ({ id, kind, title: `T-${id}`, place: 'Work', dueAt, done });
  const drafts = dueNudges(
    [item('soonEvent', 'event', inMin(30)), item('laterEvent', 'event', inMin(120)), item('pastEvent', 'event', inMin(-5)), item('card5h', 'card', inMin(300)), item('overdue', 'card', inMin(-60)), item('doneCard', 'card', inMin(60), true), item('farCard', 'card', inMin(3 * 24 * 60)), item('oldCard', 'card', inMin(-3 * 24 * 60)), item('note', 'note', inMin(10)), item('undated', 'card', null)],
    now,
    'UTC',
  );
  assert.deepEqual(drafts.map((d) => d.itemId), ['overdue', 'soonEvent', 'card5h']);
  assert.equal(drafts[0]!.title, 'Overdue: T-overdue');
  assert.match(drafts[1]!.title, /^T-soonEvent starts at 3:30/);
  assert.equal(drafts[1]!.text, 'In 30 minutes · Work');
  assert.equal(drafts[2]!.text, 'Due in about 5 hours · Work');
  assert.equal(drafts[1]!.dedupeKey, 'event:soonEvent:2026-12-01T15:30');
});

test('excerpt and readChatStream', () => {
  assert.equal(excerpt('Short  text.'), 'Short text.');
  const long = excerpt('word '.repeat(100), 40);
  assert.ok(long.length <= 40 && long.endsWith('…'));
  const body = ['data: {"type":"meta","conversationId":"c"}', '', 'data: {"type":"delta","text":"Hel"}', 'data: {"type":"done","message":{"id":"m1","content":"Hello there"},"costUsd":0}', 'data: {broken'].join('\n');
  assert.deepEqual(readChatStream(body), { messageId: 'm1', content: 'Hello there', error: null });
  assert.equal(readChatStream('data: {"type":"error","message":"Over budget."}').error, 'Over budget.');
});

test('mail picks become nudges that name the sender and never the subject in the title', async () => {
  const { mailNudges, mailPrompt } = await import('./proactive.ts');
  const mails = [
    { id: 'a', from: 'Sam Avery', subject: 'Can you send the form?', text: 'Hi, can you send it by Friday' },
    { id: 'b', from: 'Shop News', subject: 'Winter sale', text: 'Everything must go' },
  ];
  assert.match(mailPrompt(mails), /^New mail:\n- \[1\] From Sam Avery · Can you send the form\? · Hi/);
  const made = mailNudges(mails, [{ n: 1, why: 'She is waiting on a form.' }, { n: 1, why: 'again' }, { n: 9, why: 'no such mail' }]);
  assert.equal(made.length, 1);
  assert.equal(made[0]!.title, 'Mail from Sam Avery');
  assert.equal(made[0]!.dedupeKey, 'mail:a');
  assert.match(made[0]!.text, /Can you send the form\? · She is waiting/);
});
