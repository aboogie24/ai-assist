import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMatcher, coOccurrence, entitiesPrompt, entityKey, guessKind, isAboutOwner, ownerEdges, usableName } from './atlas.ts';

test('entityKey ignores case and punctuation; usableName rejects short and generic names', () => {
  assert.equal(entityKey('  Dana  Reyes! '), 'dana reyes');
  assert.equal(entityKey("O'Brien & Co."), 'o brien co');
  assert.equal(usableName('Dana'), true);
  assert.equal(usableName('Al'), false);
  assert.equal(usableName('Work'), false);
  assert.equal(usableName('2026'), false);
  assert.equal(usableName('x'.repeat(61)), false);
});

test('guessKind calls a capitalised one or two word subject a person', () => {
  assert.equal(guessKind('Dana'), 'person');
  assert.equal(guessKind('Dana Reyes'), 'person');
  assert.equal(guessKind('Platform review deck'), 'topic');
  assert.equal(guessKind('garden'), 'topic');
});

test('matcher finds whole-word mentions, aliases, and prefers the longer name', () => {
  const match = buildMatcher([
    { id: 'dana', name: 'Dana Reyes', aliases: ['Dana'] },
    { id: 'dan', name: 'Dan', aliases: [] },
    { id: 'falcon', name: 'Project Falcon', aliases: ['Falcon'] },
    { id: 'cpp', name: 'C++ course', aliases: [] },
    { id: 'bad', name: 'Work', aliases: ['x'] },
  ]);
  assert.deepEqual([...match('Lunch with dana  reyes about FALCON.')].sort(), ['dana', 'falcon']);
  assert.deepEqual([...match('Dana said yes')], ['dana']);
  assert.deepEqual([...match('Dan is here')], ['dan']);
  assert.deepEqual([...match('Dance class, Dandelion, Danas')], []);
  assert.deepEqual([...match('Starting the C++ course today')], ['cpp']);
  assert.deepEqual([...match('Back to work')], []);
  assert.equal(buildMatcher([])('anything').size, 0);
});

test('coOccurrence counts shared mentions and ignores crowds', () => {
  const links = [
    { entityId: 'a', targetId: 't1' },
    { entityId: 'b', targetId: 't1' },
    { entityId: 'a', targetId: 't2' },
    { entityId: 'b', targetId: 't2' },
    { entityId: 'c', targetId: 't2' },
    { entityId: 'c', targetId: 't3' },
    ...Array.from({ length: 13 }, (_, i) => ({ entityId: `crowd${i}`, targetId: 'newsletter' })),
  ];
  const edges = coOccurrence(links);
  assert.deepEqual(edges[0], { a: 'a', b: 'b', weight: 2 });
  assert.equal(edges.length, 3);
  assert.ok(!edges.some((e) => e.a.startsWith('crowd')));
});

test('ownerEdges joins the owner to everything a memory names, and marks what is only found in sources', () => {
  const links = [
    { entityId: 'dana', targetKind: 'fact' as const },
    { entityId: 'dana', targetKind: 'fact' as const },
    { entityId: 'dana', targetKind: 'item' as const },
    { entityId: 'falcon', targetKind: 'fact' as const },
    { entityId: 'recruiter', targetKind: 'item' as const },
  ];
  assert.deepEqual(ownerEdges(links), [
    { a: 'me', b: 'dana', weight: 2 },
    { a: 'me', b: 'falcon', weight: 1 },
    { a: 'me', b: 'recruiter', weight: 1, source: true },
  ]);
  assert.deepEqual(ownerEdges([]), []);
  assert.ok(isAboutOwner(' you ') && isAboutOwner('You') && !isAboutOwner('Your sister'));
});

test('entitiesPrompt lists facts and titles', () => {
  const p = entitiesPrompt({ facts: [{ subject: 'Dana', text: 'Dana runs the platform review.' }], titles: [{ kind: 'card', place: 'Work › Doing', title: 'Review deck' }] });
  assert.match(p, /- \[Dana\] Dana runs the platform review\./);
  assert.match(p, /- card in "Work › Doing": Review deck/);
  assert.match(entitiesPrompt({ facts: [], titles: [] }), /\(none\)/);
});
