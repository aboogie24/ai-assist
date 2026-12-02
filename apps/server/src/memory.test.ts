import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finalSensitivity, normalize, redact, selectFacts } from './memory.ts';

test('redact removes keys, passwords, card and ID numbers but leaves ordinary text', () => {
  assert.equal(redact('my key is sk-abcdefghijklmnopqrstuv ok'), 'my key is [redacted key] ok');
  assert.equal(redact('the password is hunter2 for wifi'), 'the password is [redacted] for wifi');
  assert.equal(redact('card 4242 4242 4242 4242 thanks'), 'card [redacted card number] thanks');
  assert.equal(redact('ssn 123-45-6789'), 'ssn [redacted id number]');
  assert.equal(redact('Call me at 2 pm about the 2026 plan'), 'Call me at 2 pm about the 2026 plan');
  // 16 digits that fail the Luhn check are not a card number.
  assert.equal(redact('order 1234 5678 9012 3456'), 'order 1234 5678 9012 3456');
});

test('sensitivity: people and sensitive topics are private regardless of what the model proposed', () => {
  assert.equal(finalSensitivity('Is moving to the platform team in January', 'Marcus', 'normal'), 'private');
  assert.equal(finalSensitivity('Has a doctor appointment on Tuesday', 'You', 'normal'), 'private');
  assert.equal(finalSensitivity('Prefers deep work before noon', 'You', 'normal'), 'normal');
  assert.equal(finalSensitivity('Uses Kubernetes on Proxmox', 'Home lab', 'normal'), 'normal');
  assert.equal(finalSensitivity('Anything at all', 'You', 'private'), 'private');
});

const fact = (id: string, subject: string, text: string, sensitivity: 'normal' | 'private', day = 1) => ({
  id,
  subject,
  text,
  sensitivity,
  updatedAt: new Date(2026, 0, day),
});

test('selectFacts holds back relevant private facts until approved', () => {
  const all = [
    fact('a', 'You', 'Prefers deep work before noon', 'normal'),
    fact('b', 'Marcus', 'Marcus is moving to the platform team', 'private'),
    fact('c', 'Mom', 'Mom had an appointment', 'private'),
  ];
  const held = selectFacts(all, 'help me prep for my one-on-one with Marcus', false);
  assert.deepEqual(held.send.map((f) => f.id), ['a']);
  assert.deepEqual(held.withheld.map((f) => f.id), ['b']);

  const allowed = selectFacts(all, 'help me prep for my one-on-one with Marcus', true);
  assert.deepEqual(allowed.send.map((f) => f.id), ['b', 'a']);
  assert.deepEqual(allowed.withheld, []);
});

test('selectFacts releases only the private facts the owner opened for good, and only when relevant', () => {
  const all = [
    fact('a', 'You', 'Prefers deep work before noon', 'normal'),
    fact('b', 'Marcus', 'Marcus is moving to the platform team', 'private'),
    fact('c', 'Dana', 'Dana and Marcus share an office', 'private'),
    fact('d', 'Mom', 'Mom had an appointment', 'private'),
  ];
  const picked = selectFacts(all, 'help me prep for my one-on-one with Marcus', false, 150, new Set(['b', 'd']));
  // b is open and relevant; c is relevant but not open; d is open but has nothing to do with the message.
  assert.deepEqual(picked.send.map((f) => f.id), ['b', 'a']);
  assert.deepEqual(picked.withheld.map((f) => f.id), ['c']);
  // Nothing opened: exactly as before.
  assert.deepEqual(selectFacts(all, 'help me prep for my one-on-one with Marcus', false, 150, new Set()).send.map((f) => f.id), ['a']);
});

test('selectFacts never sends private facts that are not relevant, even when approved', () => {
  const all = [fact('c', 'Mom', 'Mom had an appointment', 'private')];
  assert.deepEqual(selectFacts(all, 'what is on for today', true).send, []);
});

test('selectFacts ranks relevant facts first and respects the limit', () => {
  const all = [
    fact('old', 'You', 'Likes oat milk', 'normal', 1),
    fact('new', 'You', 'Runs on Tuesdays', 'normal', 5),
    fact('hit', 'Home lab', 'Kubernetes cluster runs on Proxmox', 'normal', 2),
  ];
  assert.deepEqual(selectFacts(all, 'how is my kubernetes cluster', false, 2).send.map((f) => f.id), ['hit', 'new']);
});

test('normalize ignores case and punctuation', () => {
  assert.equal(normalize('Prefers  deep-work, before noon.'), normalize('prefers deep work before noon'));
});

test('routing is told which outside tools are on, and to prefer them to the web', async () => {
  const { classifySystem, CLASSIFY_SYSTEM } = await import('./memory.ts');
  assert.equal(classifySystem([]), CLASSIFY_SYSTEM);
  const told = classifySystem(['travel: search_flights, search_hotels', 'github: search_code']);
  assert.ok(told.startsWith(CLASSIFY_SYSTEM));
  assert.match(told, /"web" is false whenever one of them can get what is asked, even for prices/);
  assert.match(told, /^travel: search_flights, search_hotels$/m);
  assert.match(told, /^github: search_code$/m);
});
