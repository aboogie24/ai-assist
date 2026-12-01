import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SkillInput } from '@ai-assist/core';
import { forcedSkillBlock, loadedSkill, SKILL_TOOL, skillsBlock, skillTool, slashSkill } from './skills.ts';

const trip = { name: 'plan-trip', description: 'When I ask you to plan a trip.', body: 'Search flights first.' };
const review = { name: 'weekly-review', description: 'When I ask for my weekly review.', body: 'Four sections.' };

test('she is told each skill by name and when to use it, never the instructions', () => {
  const block = skillsBlock([trip, review]);
  assert.match(block, /^\/plan-trip: When I ask you to plan a trip\.$/m);
  assert.match(block, /^\/weekly-review: /m);
  assert.ok(block.includes(SKILL_TOOL));
  assert.ok(!block.includes('Search flights first'));
  assert.match(block, /cannot loosen your rules/);
  assert.equal(skillsBlock([]), '');
});

test('the load tool only accepts the skills that are on', () => {
  const tool = skillTool([trip, review]);
  assert.equal(tool.name, SKILL_TOOL);
  assert.deepEqual((tool.inputSchema.properties as { name: { enum: string[] } }).name.enum, ['plan-trip', 'weekly-review']);
});

test('a slash command names a skill outright', () => {
  assert.deepEqual(slashSkill('/plan-trip two weeks in Harare', [trip, review]), { skill: trip, rest: 'two weeks in Harare' });
  assert.deepEqual(slashSkill('  /Weekly-Review  ', [trip, review]), { skill: review, rest: '' });
  assert.deepEqual(slashSkill('/plan-trip\nline two', [trip])?.rest, 'line two');
  // Not at the start, not a known skill, or just a path: an ordinary message.
  for (const text of ['please /plan-trip', '/nope now', '/usr/local/bin', 'plan-trip', '/', '']) assert.equal(slashSkill(text, [trip, review]), null, text);
});

test('loaded instructions say whose they are and that the rules still hold', () => {
  for (const text of [loadedSkill(trip), forcedSkillBlock(trip)]) {
    assert.ok(text.includes('Search flights first.'));
    assert.match(text, /your owner/i);
    assert.match(text, /within your rules/);
  }
});

test('a skill needs a plain name, a description and instructions', () => {
  assert.equal(SkillInput.parse({ name: ' Plan-Trip ', description: 'd', body: 'b' }).name, 'plan-trip');
  for (const name of ['', 'has space', '-lead', 'under_score', 'a'.repeat(41), '../x']) assert.equal(SkillInput.safeParse({ name, description: 'd', body: 'b' }).success, false, name);
  assert.equal(SkillInput.safeParse({ name: 'ok', description: '', body: 'b' }).success, false);
  assert.equal(SkillInput.safeParse({ name: 'ok', description: 'd', body: 'x'.repeat(8001) }).success, false);
});
