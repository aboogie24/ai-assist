import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryBlock, ownerBlock, persona } from './persona.ts';
import { noticePrompt } from './proactive.ts';

const empty = { mission: '', about: '', style: '' };

test('with nothing written she still has a character and a purpose', () => {
  const text = persona(empty);
  assert.match(text, /^You are Nefertiti/);
  assert.match(text, /What you are for:/);
  assert.doesNotMatch(text, /In their own words/);
});

test("the owner's words sit between her character and the rules, so the rules have the last word", () => {
  const text = persona({ mission: 'Keep the week on track.', about: '  Runs a small studio. ', style: '' });
  const at = (s: string) => text.indexOf(s);
  assert.ok(at('What you are for:') < at('In their own words.'));
  assert.ok(at('Keep the week on track.') < at('Your memory:'));
  assert.ok(at('Runs a small studio.') < at('Privacy:'));
  assert.match(text, /About them:\nRuns a small studio\.\n/);
  // A part left empty is left out.
  assert.doesNotMatch(text, /How they want you to work with them/);
  assert.match(text, /does not change the rules further down/);
});

test('she is no longer told she can never change anything', () => {
  const text = persona(empty);
  assert.doesNotMatch(text, /but not change them/);
  assert.doesNotMatch(text, /You cannot send email/);
  assert.match(text, /spelled out in the sections that follow/);
});

test('she is told the time on their clock when it is known', () => {
  const base = { facts: [], withheldPrivate: 0, ownerName: 'Tester', now: new Date('2026-12-01T03:00:00Z') };
  assert.match(memoryBlock({ ...base, local: 'Monday 30 November 2026, 22:00 (America/New_York)' }), /It is now Monday 30 November 2026, 22:00 \(America\/New_York\) where they are\./);
  assert.match(memoryBlock(base), /on their server: Tue, 01 Dec 2026/);
});

test('her own look over the day is given the mission, and nothing extra when there is none', () => {
  const day = { now: 'Mon 30 Nov, 15:00', facts: [], soon: [], changed: [], raised: [] };
  assert.match(noticePrompt({ ...day, owner: ownerBlock({ ...empty, mission: 'Ship the book by March.' }) }), /The mission they have given you:\nShip the book by March\./);
  assert.equal(ownerBlock(empty), '');
  assert.doesNotMatch(noticePrompt(day), /\n\n\n/);
});
