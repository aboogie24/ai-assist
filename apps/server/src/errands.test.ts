import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DONE_TITLE, endedTitle, errandBlock, FAILED_TITLE, ROUTINE_DONE_TITLE, ROUTINE_FAILED_TITLE, outOfTime, stepText, toErrand, type ErrandRow } from './errands.ts';
import { Classification } from './memory.ts';

test('a step says what she did without carrying a whole address', () => {
  assert.equal(stepText({ type: 'web', kind: 'search', text: 'roof   repair\nreviews' }), 'Searched: roof repair reviews');
  assert.equal(stepText({ type: 'web', kind: 'fetch', text: 'https://www.example.com/a/long/path?with=things' }), 'Read a page on example.com');
  assert.equal(stepText({ type: 'web', kind: 'fetch', text: 'not an address' }), 'Read a page');
  assert.equal(stepText({ type: 'tool', server: 'budget', tool: 'list_accounts', asks: false }), 'Used budget · list_accounts');
  assert.equal(stepText({ type: 'tool', server: 'budget', tool: 'pay_bill', asks: true }), 'Wants to use budget · pay_bill');
  assert.equal(stepText({ type: 'tool', server: 'tasks', tool: 'save_task', asks: false }), 'Looked at your task list');
  assert.equal(stepText({ type: 'web', kind: 'search', text: 'x'.repeat(500) }).length, 'Searched: '.length + 120);
});

test('she is told which kind of errand it is, and that she changes nothing', () => {
  const web = errandBlock({ web: true, maxMinutes: 10 });
  assert.match(web, /reads the web, so nothing private/);
  assert.match(web, /about 10 minutes/);
  const own = errandBlock({ web: false, maxMinutes: 5 });
  assert.match(own, /does not use the web/);
  for (const block of [web, own]) {
    assert.match(block, /You change nothing during an errand/);
    assert.match(block, /cannot ask them anything/);
  }
});

test('the notification titles never say what the errand was about', () => {
  for (const title of [DONE_TITLE, FAILED_TITLE]) assert.match(title, /what you asked me to look into/);
  assert.match(outOfTime(1), /\(1 minute\)/);
  assert.match(outOfTime(10), /\(10 minutes\)/);
});

test('an errand is shown with its steps and without the owner\'s own choice about the web', () => {
  const row: ErrandRow = {
    id: 'e1', userId: 'u1', conversationId: 'c1', requestMessageId: 'm1', messageId: 'm2', resultMessageId: null, status: 'running', webAsked: true, web: true,
    steps: [{ at: '2026-12-12T10:00:00.000Z', text: 'Searched: roofers' }], problem: null, attempts: 1, routineId: null, createdAt: new Date('2026-12-12T09:59:00Z'), startedAt: new Date('2026-12-12T10:00:00Z'), finishedAt: null,
  };
  const shown = toErrand(row);
  assert.equal(shown.status, 'running');
  assert.equal(shown.steps.length, 1);
  assert.equal(shown.startedAt, '2026-12-12T10:00:00.000Z');
  assert.equal(shown.finishedAt, null);
  assert.ok(!('webAsked' in shown) && !('userId' in shown) && !('requestMessageId' in shown));
});

test('the router may leave "big" out, and an older answer without it still reads', () => {
  assert.equal(Classification.parse({ taskClass: 'general', web: false }).big, undefined);
  assert.equal(Classification.parse({ taskClass: 'general', web: true, big: true }).big, true);
});

test('only a failure that passes on its own is worth a second try', async () => {
  const { isTemporary } = await import('./errands.ts');
  assert.equal(isTemporary('Anthropic is rate-limiting requests right now. Try again in a moment.'), true);
  assert.equal(isTemporary("Could not reach Anthropic. Check the server's internet connection."), true);
  assert.equal(isTemporary('Anthropic returned an error (529).'), true);
  assert.equal(isTemporary('Anthropic returned an error (500).'), true);
  assert.equal(isTemporary('The model call failed.'), true);
  assert.equal(isTemporary('Anthropic returned an error (400).'), false);
  assert.equal(isTemporary('The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.'), false);
  assert.equal(isTemporary('Anthropic rejected the request: too long'), false);
  assert.equal(isTemporary('The monthly budget is used up, so I did not start this.'), false);
  assert.equal(isTemporary(null), false);
});

test('a routine\'s run says it was a routine, and never what it was about', () => {
  assert.equal(endedTitle({ routineId: null }, true), DONE_TITLE);
  assert.equal(endedTitle({ routineId: null }, false), FAILED_TITLE);
  assert.equal(endedTitle({ routineId: 'r1' }, true), ROUTINE_DONE_TITLE);
  assert.equal(endedTitle({ routineId: 'r1' }, false), ROUTINE_FAILED_TITLE);
});
