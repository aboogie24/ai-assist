import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costUsd, decide, DEFAULT_MODELS, pickKind, route, routeTable, stepUp } from './policy.ts';

test('under 80% nothing changes', () => {
  assert.deepEqual(decide({ wanted: 'deep', forced: false, spentUsd: 100, monthlyBudgetUsd: 250 }), { taskClass: 'deep' });
});

test('at 80% deep drops to general unless forced', () => {
  const d = decide({ wanted: 'deep', forced: false, spentUsd: 200, monthlyBudgetUsd: 250 });
  assert.equal(d.taskClass, 'general');
  assert.equal(d.downgradedFrom, 'deep');
  assert.equal(decide({ wanted: 'deep', forced: true, spentUsd: 200, monthlyBudgetUsd: 250 }).taskClass, 'deep');
  assert.equal(decide({ wanted: 'general', forced: false, spentUsd: 200, monthlyBudgetUsd: 250 }).taskClass, 'general');
});

test('at 100% only quick runs, even when forced', () => {
  assert.equal(decide({ wanted: 'deep', forced: true, spentUsd: 250, monthlyBudgetUsd: 250 }).taskClass, 'quick');
  assert.equal(decide({ wanted: 'general', forced: false, spentUsd: 300, monthlyBudgetUsd: 250 }).taskClass, 'quick');
  assert.deepEqual(decide({ wanted: 'quick', forced: false, spentUsd: 300, monthlyBudgetUsd: 250 }), { taskClass: 'quick' });
});

test('a budget of 0 means no cap', () => {
  assert.equal(decide({ wanted: 'deep', forced: false, spentUsd: 9999, monthlyBudgetUsd: 0 }).taskClass, 'deep');
});

test('cost uses per-million prices', () => {
  assert.equal(costUsd('claude-sonnet-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 12);
  assert.ok(Math.abs(costUsd('claude-haiku-5-5', { inputTokens: 2000, outputTokens: 1000 }) - 0.0007) < 1e-9);
  assert.equal(costUsd('some-unknown-model', { inputTokens: 5, outputTokens: 5 }), 0);
});

test('a reply steps up one class, once, and never when the owner chose the class', () => {
  const free = { forced: false, already: false, spentUsd: 0, monthlyBudgetUsd: 250 };
  assert.equal(stepUp({ ...free, from: 'quick' }), 'general');
  assert.equal(stepUp({ ...free, from: 'general' }), 'deep');
  assert.equal(stepUp({ ...free, from: 'deep' }), null);
  assert.equal(stepUp({ ...free, from: 'general', forced: true }), null);
  assert.equal(stepUp({ ...free, from: 'general', already: true }), null);
});

test('a step up obeys the budget', () => {
  // Past 80%, deep work is off, so general cannot step up to it; quick can still reach general.
  assert.equal(stepUp({ from: 'general', forced: false, already: false, spentUsd: 200, monthlyBudgetUsd: 250 }), null);
  assert.equal(stepUp({ from: 'quick', forced: false, already: false, spentUsd: 200, monthlyBudgetUsd: 250 }), 'general');
  // At the cap only the small model runs.
  assert.equal(stepUp({ from: 'quick', forced: false, already: false, spentUsd: 250, monthlyBudgetUsd: 250 }), null);
  assert.equal(stepUp({ from: 'general', forced: false, already: false, spentUsd: 9999, monthlyBudgetUsd: 0 }), 'deep');
});

test('one kind per reply: private first, then pictures, then what the router said', () => {
  assert.equal(pickKind({ said: 'code', pictures: true, private: true }), 'private');
  assert.equal(pickKind({ said: 'code', pictures: true, private: false }), 'pictures');
  assert.equal(pickKind({ said: 'code', pictures: false, private: false }), 'code');
  assert.equal(pickKind({ said: 'writing', pictures: false, private: false }), 'writing');
  assert.equal(pickKind({ said: null, pictures: false, private: false }), 'other');
  // A model cannot name the kinds the server decides.
  assert.equal(pickKind({ said: 'private', pictures: false, private: false }), 'other');
  assert.equal(pickKind({ said: 'pictures', pictures: false, private: false }), 'other');
});

test('with nothing configured every kind uses the class\'s usual model', () => {
  const table = routeTable({}, DEFAULT_MODELS);
  assert.deepEqual(table, {});
  for (const kind of ['private', 'pictures', 'code', 'writing', 'other'] as const) assert.deepEqual(route(DEFAULT_MODELS, table, kind, 'deep'), DEFAULT_MODELS.deep);
});

test('a kind can have its own model for one class, and its own effort', () => {
  const table = routeTable({ MODEL_CODE_DEEP: ' claude-opus-5-5 ', MODEL_CODE_DEEP_EFFORT: 'max', MODEL_PRIVATE_GENERAL: 'some-local-model', MODEL_PRIVATE_GENERAL_EFFORT: 'enormous', MODEL_OTHER_DEEP: 'ignored', MODEL_WRITING_QUICK: '  ' }, DEFAULT_MODELS);
  assert.deepEqual(route(DEFAULT_MODELS, table, 'code', 'deep'), { model: 'claude-opus-5-5', effort: 'max' });
  // Only that class: code at general is the usual general model.
  assert.deepEqual(route(DEFAULT_MODELS, table, 'code', 'general'), DEFAULT_MODELS.general);
  // An effort that is not one of the five falls back to the class's.
  assert.deepEqual(route(DEFAULT_MODELS, table, 'private', 'general'), { model: 'some-local-model', effort: DEFAULT_MODELS.general.effort });
  assert.deepEqual(route(DEFAULT_MODELS, table, 'other', 'deep'), DEFAULT_MODELS.deep);
  assert.deepEqual(route(DEFAULT_MODELS, table, 'writing', 'quick'), DEFAULT_MODELS.quick);
});
