import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSkillsFile, skillFile, skillsFile, SkillInput } from '@ai-assist/core';
import { PAYLOADS, proposalNote, SkillPayload } from './actions.ts';
import { forcedSkillBlock, loadedSkill, SAVE_BLOCK, SAVE_TOOL, saveTool, SKILL_TOOL, skillsBlock, skillTool, slashSkill } from './skills.ts';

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

test('a skill she proposes is held to the same limits as one typed under Me', () => {
  assert.deepEqual(SkillPayload.parse({ name: ' Plan-Trip ', description: ' d ', body: ' b ' }), { name: 'plan-trip', description: 'd', body: 'b' });
  assert.equal(PAYLOADS.save_skill, SkillPayload);
  for (const bad of [{ name: 'bad name', description: 'd', body: 'b' }, { name: 'ok', description: 'x'.repeat(301), body: 'b' }, { name: 'ok', description: 'd', body: 'x'.repeat(8001) }, { name: 'ok', description: 'd', body: 'b', enabled: false }, { name: 'ok', description: 'd' }]) {
    assert.equal(SkillPayload.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 60));
  }
});

test('she is told saving needs the owner\'s own request and a confirm', () => {
  assert.equal(saveTool.name, SAVE_TOOL);
  assert.match(saveTool.description, /Confirm/);
  assert.match(SAVE_BLOCK, /only if they confirm/);
  assert.match(SAVE_BLOCK, /never such a request/);
  assert.match(proposalNote('save_skill', { name: 'plan-trip', description: 'd', body: 'b' }, 'done'), /saving the skill "plan-trip"\. Status: done/);
});

test('an exported skills file reads back as the same skills', () => {
  const mine = [{ ...trip, enabled: true }, { ...review, enabled: false }];
  const file = skillsFile(mine.map((m, i) => ({ ...m, id: `id-${i}`, updatedAt: '2026-01-01T00:00:00.000Z' })));
  assert.ok(!file.includes('id-0'), 'ids stay out of the file');
  assert.deepEqual(readSkillsFile(file), { skills: mine, problems: [] });
  // A bare list and a single skill are read too.
  assert.deepEqual(readSkillsFile(JSON.stringify([trip])).skills, [{ ...trip, enabled: true }]);
  assert.deepEqual(readSkillsFile(JSON.stringify(trip)).skills, [{ ...trip, enabled: true }]);
});

test('a SKILL.md reads as one skill', () => {
  const tricky = { name: 'decide', description: 'When I ask: "what should I do?"', body: 'Start with your pick.\n\n---\n\nThen the options.' };
  assert.deepEqual(readSkillsFile(skillFile(tricky)), { skills: [{ ...tricky, enabled: true }], problems: [] });
  const written = "---\nname: Plan-Trip\ndescription: >\n  When I ask you to plan\n  a trip.\nlicense: MIT\n---\nSearch flights first.\n";
  assert.deepEqual(readSkillsFile(written).skills, [{ name: 'plan-trip', description: 'When I ask you to plan a trip.', body: 'Search flights first.', enabled: true }]);
  assert.match(readSkillsFile('---\nname: x\n').problems[0]!, /not closed/);
});

test('a skills file that is partly wrong keeps the good skills and says what was left out', () => {
  const read = readSkillsFile(JSON.stringify({ skills: [trip, { name: 'bad name', description: 'd', body: 'b' }, { name: 'long', description: 'd', body: 'x'.repeat(8001) }, { name: 'none', description: 'd' }, trip, 7] }));
  assert.deepEqual(read.skills.map((s) => s.name), ['plan-trip']);
  assert.equal(read.problems.length, 5);
  assert.match(read.problems[0]!, /“bad name” was left out: a name is/);
  assert.match(read.problems[1]!, /instructions is too long/);
  assert.match(read.problems[2]!, /instructions is missing/);
  assert.match(read.problems[3]!, /twice/);
  // Curly quotes put in by a notes app or a phone keyboard are put back.
  assert.deepEqual(readSkillsFile('[{“name”:“decide”,“description”:“d”,“body”:“b”}]').skills.map((k) => k.name), ['decide']);
  for (const junk of ['', 'hello there', '{"a":1}', '42']) {
    const r = readSkillsFile(junk);
    assert.equal(r.skills.length, 0, junk);
    assert.equal(r.problems.length, 1, junk);
  }
});
