import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CUT_OFF, handover, joinText, joinWeb, planBlock, reasonOf, TOOLS_SPENT, whyStepUp, withHandover } from './stepup.ts';

test('a reply is handed up when she asks, when it is cut off, or when a chat reply runs out of tool calls', () => {
  const plain = { stopped: false, truncated: false, toolsSpent: false };
  assert.equal(whyStepUp(plain, null, false), null);
  assert.equal(whyStepUp({ ...plain, stopped: true }, 'The sums do not add up.', false), 'The sums do not add up.');
  // Stopped by some other tool, not by her asking: not a reason.
  assert.equal(whyStepUp({ ...plain, stopped: true }, null, false), null);
  assert.equal(whyStepUp({ ...plain, truncated: true }, null, false), CUT_OFF);
  assert.equal(whyStepUp({ ...plain, toolsSpent: true }, null, false), TOOLS_SPENT);
  // An errand that used all its calls has hit its own limit.
  assert.equal(whyStepUp({ ...plain, toolsSpent: true }, null, true), null);
});

test('the reason she gives is kept to one short line', () => {
  assert.equal(reasonOf({ reason: '  two\nlines  ' }), 'two lines');
  assert.equal(reasonOf({}), 'It needs more careful thinking.');
  assert.equal(reasonOf(null), 'It needs more careful thinking.');
  assert.equal(reasonOf({ reason: 'x'.repeat(900) }).length, 300);
});

test('the handover carries what was said and what the tools returned', () => {
  const block = handover({ reason: 'Hard.', said: 'So far: two options. ', calls: [{ name: 'list_tasks', input: { open: true }, text: 'Three open.' }, { name: 'save_task', input: {}, text: 'No.', isError: true }] });
  assert.match(block, /^<handover>\nWhy it was handed to you: Hard\./);
  assert.match(block, /<said>\nSo far: two options\.\n<\/said>/);
  assert.match(block, /<call tool="list_tasks">\n<input>\{"open":true\}<\/input>\n<returned>\nThree open\.\n<\/returned>/);
  assert.match(block, /<call tool="save_task" failed="true">/);
  assert.match(handover({ reason: 'Hard.', said: ' ', calls: [] }), /Nothing has been shown to the owner yet\.\nNo tool calls were made\./);
});

test('a long handover cuts long results and drops the oldest calls', () => {
  const big = handover({ reason: 'r', said: '', calls: [{ name: 'a', input: {}, text: 'x'.repeat(7000) }] });
  assert.match(big, /\(cut: 1000 more characters\)/);
  const many = handover({ reason: 'r', said: '', calls: Array.from({ length: 12 }, (_, i) => ({ name: `t${i}`, input: {}, text: 'y'.repeat(5000) })) });
  assert.ok(many.length < 42_000);
  assert.doesNotMatch(many, /tool="t0"/);
  assert.match(many, /tool="t11"/);
  assert.match(many, /earlier ones are left out for length/);
});

test('the handover goes at the end of the last message, whatever its shape', () => {
  const turns = [{ role: 'user' as const, content: 'first' }, { role: 'user' as const, content: 'last' }];
  const out = withHandover(turns, '<handover/>');
  assert.equal(out[1]!.content, 'last\n\n<handover/>');
  assert.equal(turns[1]!.content, 'last');
  const parts = withHandover([{ role: 'user', content: [{ type: 'text', text: 'see this' }] }], '<handover/>');
  assert.deepEqual(parts[0]!.content, [{ type: 'text', text: 'see this' }, { type: 'text', text: '<handover/>' }]);
});

test('the two halves of a reply read as one', () => {
  assert.equal(joinText('One. ', ' Two.'), 'One.\n\nTwo.');
  assert.equal(joinText('', 'Two.'), 'Two.');
  assert.equal(joinText('One.', ' '), 'One.');
  const a = { searches: 1, fetches: 0, queries: ['q1'], fetched: [], sources: [{ url: 'https://example.com/a', title: 'A' }] };
  const b = { searches: 2, fetches: 1, queries: ['q2'], fetched: ['https://example.com/b'], sources: [{ url: 'https://example.com/a', title: 'A' }, { url: 'https://example.com/b', title: 'B' }] };
  assert.deepEqual(joinWeb(a, b), { searches: 3, fetches: 1, queries: ['q1', 'q2'], fetched: ['https://example.com/b'], sources: [{ url: 'https://example.com/a', title: 'A' }, { url: 'https://example.com/b', title: 'B' }] });
  assert.equal(joinWeb(undefined, b), b);
  assert.equal(joinWeb(a, undefined), a);
});

test('an empty plan adds nothing to her instructions', () => {
  assert.equal(planBlock('  '), '');
  assert.match(planBlock('1. Look.'), /<plan>\n1\. Look\.\n<\/plan>/);
});
