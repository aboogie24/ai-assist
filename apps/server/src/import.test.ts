import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExportFile, planImport } from './import.ts';

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();
const fact = (text: string, extra: Record<string, unknown> = {}) => ({ id: 'x', text, subject: 'You', sensitivity: 'normal', source: 'chat', createdAt: day(1), updatedAt: day(2), deletedAt: null, history: [{ id: 'h', factId: 'x', change: 'Learned in conversation', previousText: null, createdAt: day(1) }], ...extra });
const conversation = (title: string, n: number, extra: Record<string, unknown> = {}) => ({
  id: `c${n}`,
  title,
  createdAt: day(n),
  updatedAt: day(n),
  messages: [
    { id: 'm1', role: 'user', content: 'When is the offsite?', model: null, taskClass: null, createdAt: day(n) },
    { id: 'm2', role: 'assistant', content: 'On the 14th.', model: 'mock', taskClass: 'quick', createdAt: day(n) },
  ],
  ...extra,
});
const file = (facts: unknown[], conversations: unknown[] = []) => ExportFile.parse({ exportedAt: day(3), owner: { name: 'Dana', createdAt: day(1) }, facts, conversations, modelCalls: [{ anything: 1 }], files: [] });
const empty = { facts: [], conversations: [] };

test('an export is added whole to an empty server, with its dates, tags and history', () => {
  const plan = planImport(file([fact('Dana prefers morning meetings.'), fact('Marcus is moving to Leeds.', { subject: 'Marcus', sensitivity: 'private' })], [conversation('Offsite', 4)]), empty, { conversations: true });
  assert.deepEqual(plan.counts.memories, { add: 2, private: 1, alreadyHere: 0, deleted: 0, unreadable: 0 });
  assert.deepEqual(plan.counts.conversations, { add: 1, messages: 2, alreadyHere: 0, unreadable: 0 });
  assert.equal(plan.facts[0]!.createdAt.toISOString(), day(1));
  assert.equal(plan.facts[0]!.updatedAt.toISOString(), day(2));
  assert.equal(plan.facts[0]!.source, 'chat');
  assert.equal(plan.facts[0]!.history[0]!.change, 'Learned in conversation');
  assert.equal(plan.facts[1]!.sensitivity, 'private');
  assert.equal(plan.conversations[0]!.messages[1]!.taskClass, 'quick');
});

test('what is already here is left out, however it is spaced or capitalised', () => {
  const here = { facts: [{ subject: 'you', text: 'dana prefers  morning meetings.' }], conversations: [{ id: 'other', title: 'Offsite', createdAt: new Date(day(4)) }] };
  const plan = planImport(file([fact('Dana prefers morning meetings.'), fact('Dana cycles to work.')], [conversation('Offsite', 4), conversation('Budget', 5)]), here, { conversations: true });
  assert.deepEqual(plan.facts.map((f) => f.text), ['Dana cycles to work.']);
  assert.equal(plan.counts.memories.alreadyHere, 1);
  assert.deepEqual(plan.conversations.map((c) => c.title), ['Budget']);
  assert.equal(plan.counts.conversations.alreadyHere, 1);
});

test('a memory deleted in the export stays deleted, and the same one twice is added once', () => {
  const plan = planImport(file([fact('Old plan.', { deletedAt: day(2) }), fact('Dana cycles to work.'), fact('Dana cycles to work.')]), empty, { conversations: true });
  assert.deepEqual(plan.counts.memories, { add: 1, private: 0, alreadyHere: 1, deleted: 1, unreadable: 0 });
});

test('conversations are left alone when not asked for', () => {
  const plan = planImport(file([], [conversation('Offsite', 4)]), empty, { conversations: false });
  assert.equal(plan.conversations.length, 0);
  assert.equal(plan.counts.conversations.add, 0);
});

test('a broken row is counted and skipped, not fatal', () => {
  const plan = planImport(file([fact(''), { nonsense: true }, fact('Dana cycles to work.', { createdAt: 'not a date' }), fact('Fine.')], [conversation('Empty', 6, { messages: [] }), { title: 7 }]), empty, { conversations: true });
  assert.equal(plan.counts.memories.add, 1);
  assert.equal(plan.counts.memories.unreadable, 3);
  assert.equal(plan.counts.conversations.unreadable, 2);
});

test('a file with no tag is tagged by the usual rules, and secrets are still redacted', () => {
  const plan = planImport(file([fact('Dana has a doctor appointment on Friday.', { sensitivity: undefined }), fact('Card 4242 4242 4242 4242 is the shared one.')]), empty, { conversations: true });
  assert.equal(plan.facts[0]!.sensitivity, 'private');
  assert.match(plan.facts[1]!.text, /redacted card number/);
});

test('something that is not an export is refused', () => {
  assert.equal(ExportFile.safeParse({ hello: 'world' }).success, false);
  assert.equal(ExportFile.safeParse([1, 2]).success, false);
});
