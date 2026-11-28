import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costUsd, decide } from './policy.ts';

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
