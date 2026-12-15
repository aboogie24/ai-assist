import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SKILL_LIMITS } from '@ai-assist/core';
import { STARTER_SKILLS, startersToGive } from './starters.ts';

const a = { name: 'a', description: 'When a.', body: 'Do a.', enabled: true };
const b = { name: 'b', description: 'When b.', body: 'Do b.', enabled: true };

test('the starter files that ship are well formed and inside the limits', () => {
  assert.ok(STARTER_SKILLS.length >= 2);
  for (const s of STARTER_SKILLS) {
    assert.match(s.name, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.ok(s.description.length <= SKILL_LIMITS.description);
    assert.ok(s.body.length <= SKILL_LIMITS.body);
  }
  assert.equal(new Set(STARTER_SKILLS.map((s) => s.name)).size, STARTER_SKILLS.length);
});

test('a new account gets every starter, and is not given them twice', () => {
  const first = startersToGive([a, b], [], []);
  assert.deepEqual(first.add.map((s) => s.name), ['a', 'b']);
  assert.deepEqual(first.offered, ['a', 'b']);
  const again = startersToGive([a, b], first.offered, ['a', 'b']);
  assert.deepEqual(again.add, []);
  assert.deepEqual(again.offered, ['a', 'b']);
});

test('a starter the owner removed does not come back, and a new one still arrives', () => {
  const next = startersToGive([a, b], ['a'], []);
  assert.deepEqual(next.add.map((s) => s.name), ['b']);
  assert.deepEqual(next.offered, ['a', 'b']);
});

test("the owner's own skill of the same name wins, and is not offered again later", () => {
  const next = startersToGive([a, b], [], ['a']);
  assert.deepEqual(next.add.map((s) => s.name), ['b']);
  assert.deepEqual(next.offered, ['a', 'b']);
});

test('a full list is left alone, and the starter waits for room', () => {
  const full = Array.from({ length: 3 }, (_, i) => `mine-${i}`);
  const none = startersToGive([a, b], [], full, 3);
  assert.deepEqual(none.add, []);
  assert.deepEqual(none.offered, []);
  const one = startersToGive([a, b], [], full.slice(1), 3);
  assert.deepEqual(one.add.map((s) => s.name), ['a']);
  assert.deepEqual(one.offered, ['a']);
});
