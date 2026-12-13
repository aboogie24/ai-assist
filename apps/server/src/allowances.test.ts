import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWANCE_LIMITS } from '@ai-assist/core';
import { isLapsed, lapsesAt, standingFor } from './allowances.ts';

test('a card on a list that exists can stop being asked, for that list only', () => {
  const a = standingFor('create_card', { title: 'Renew the registration' }, 'Home › To do', 'list123');
  assert.deepEqual(a, { scope: 'list:list123', label: 'Add cards to Home › To do' });
  const b = standingFor('create_card', { title: 'Other' }, 'Work › Doing', 'list456');
  assert.notEqual(a!.scope, b!.scope);
});

test('a card that would make a new list is always asked', () => {
  assert.equal(standingFor('create_card', { title: 'x' }, 'Home › To do (a new list)', 'new:board1:To do'), null);
  assert.equal(standingFor('create_card', { title: 'x' }, 'Home', null), null);
});

test('what cannot be taken back is always asked', () => {
  assert.equal(standingFor('send_email', { to: ['a@example.com'], subject: 's', body: 'b' }, '', null), null);
  assert.equal(standingFor('save_skill', { name: 'x', description: 'd', body: 'b' }, '', null), null);
  assert.equal(standingFor('update_email', { email: 'Invoice', trash: true }, '', 'm1'), null);
  assert.equal(standingFor('update_card', { card: 'Old', archive: true }, '', 'card:1'), null);
});

test('filing mail and changing a card can stop being asked when nothing is thrown away', () => {
  assert.equal(standingFor('update_email', { email: 'Invoice', read: true }, '', 'm1')?.scope, 'mail');
  assert.equal(standingFor('update_card', { card: 'Old', done: true }, '', 'card:1')?.scope, 'cards');
  assert.equal(standingFor('draft_email', { to: ['a@example.com'], subject: 's', body: 'b' }, '', null)?.scope, 'drafts');
});

test('an outside tool can stop being asked only when it is known not to destroy anything', () => {
  const call = { server: 'home', tool: 'restart_thing', input: { name: 'a' } };
  assert.deepEqual(standingFor('use_tool', call, '', null, { destructive: false }), { scope: 'tool:home__restart_thing', label: 'Use restart_thing on home' });
  assert.equal(standingFor('use_tool', call, '', null, { destructive: true }), null);
  assert.equal(standingFor('use_tool', call, '', null), null);
});

test('one lapses when it has not been used for long enough, counted from its last use', () => {
  const day = 86_400_000;
  const made = new Date('2026-01-01T00:00:00Z');
  const idle = ALLOWANCE_LIMITS.idleDays * day;
  assert.equal(isLapsed({ createdAt: made, lastUsedAt: null }, new Date(made.getTime() + idle - 1)), false);
  assert.equal(isLapsed({ createdAt: made, lastUsedAt: null }, new Date(made.getTime() + idle)), true);
  const used = new Date(made.getTime() + 60 * day);
  assert.equal(isLapsed({ createdAt: made, lastUsedAt: used }, new Date(made.getTime() + idle + day)), false);
  assert.equal(lapsesAt({ createdAt: made, lastUsedAt: used }).getTime(), used.getTime() + idle);
});
