import assert from 'node:assert/strict';
import { test } from 'node:test';
import { likelyDuplicates, mergedAliases, buildMatcher, coOccurrence, entitiesPrompt, entityKey, guessKind, isAboutOwner, namesInMemories, ownerEdges, peopleFromSources, personName, sameNameish, standingAllowance, topicsNamed, usableName } from './atlas.ts';
import { atlasAgo, atlasQuiet, atlasWithin, focusAtlas, layoutAtlas, relaxAtlas, searchAtlas, sortAtlas } from '@ai-assist/core';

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
  assert.equal(guessKind('Tomás'), 'person');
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

test('namesInMemories finds people inside a memory filed under the owner', () => {
  const found = namesInMemories([
    'The owner has three children: Maya (also called Mimi), age 9, Theo, age 5, and Ines, age 3, as of November 2, 2026.',
    'Prefers deep work in the morning. Reports to Dana Reyes at Northwind.',
    'Going to Lisbon in March for the offsite. After Lisbon, a week off.',
    'Likes early runs on Saturday. Uses NASA data at work.',
    'Marcus is on the Falcon project with Dana.',
  ]);
  const by = new Map(found.map((f) => [f.name, f]));
  assert.deepEqual(by.get('Maya'), { name: 'Maya', kind: 'person', aliases: ['Mimi'] });
  assert.equal(by.get('Theo')?.kind, 'person');
  assert.equal(by.get('Ines')?.kind, 'person');
  assert.equal(by.get('Dana Reyes')?.kind, 'person');
  assert.equal(by.get('Northwind')?.kind, 'org');
  assert.equal(by.get('Lisbon')?.kind, 'place');
  assert.equal(by.get('Falcon')?.kind, 'project');
  for (const no of ['Mimi', 'The', 'November', 'March', 'Prefers', 'Reports', 'Going', 'Likes', 'Uses', 'Saturday', 'After', 'NASA', 'After Lisbon']) assert.ok(!by.has(no), no);
  assert.deepEqual(namesInMemories([]), []);
});

test('personName accepts people and rejects shops, systems and single words', () => {
  assert.equal(personName('Dana Reyes'), 'Dana Reyes');
  assert.equal(personName('"Reyes, Dana"'), 'Dana Reyes');
  assert.equal(personName('Mary-Jane O’Neil'), 'Mary-Jane O’Neil');
  assert.equal(personName('Dana Reyes (Acme)'), 'Dana Reyes');
  for (const no of ['Airline', 'Dana', 'Acme Support', 'Dana via LinkedIn', 'The Daily Brief', 'dana@work.test', 'ACME BILLING', 'First National Bank']) assert.equal(personName(no), null, no);
});

test('peopleFromSources finds repeat correspondents and attendees, not newsletters or one-offs', () => {
  const items = [
    { kind: 'email', text: 'From: Sam Okafor <sam@work.test>\nTo: you\n\nLunch?' },
    { kind: 'email', text: 'From: "Okafor, Sam" <sam@work.test>\nTo: you\n\nMoved to 1pm.' },
    { kind: 'event', text: 'When: 2026-12-01T10:00\nWith: Sam Okafor, Priya Nair, room-4@resource.calendar.test' },
    { kind: 'email', text: 'From: you@me.test\nTo: Priya Nair <priya@work.test>, Jo Bloggs <jo@x.test>\nSent by you.\n\nSee attached.' },
    { kind: 'email', text: 'From: Weekly Digest <newsletter@news.test>\nTo: you\n\nTop stories' },
    { kind: 'email', text: 'From: Weekly Digest <newsletter@news.test>\nTo: you\n\nMore stories' },
    { kind: 'email', text: 'From: Riley Chen <no-reply@tickets.test>\nTo: you\n\nYour ticket' },
    { kind: 'email', text: 'From: Riley Chen <no-reply@tickets.test>\nTo: you\n\nYour ticket again' },
    { kind: 'email', text: 'From: Alex Tester <alex@me.test>\nTo: you\n\nNote to self' },
    { kind: 'email', text: 'From: Alex Tester <alex@me.test>\nTo: you\n\nAnother' },
    { kind: 'note', text: 'From: Nora Field <nora@x.test>\nFrom: Nora Field <nora@x.test>' },
    { kind: 'email', text: 'From: Someone Else <s@x.test>\nTo: you\n\nI met Sam Okafor and Sam Okafor again' },
  ];
  assert.deepEqual(peopleFromSources(items, { ownerName: 'Alex Tester' }), ['Sam Okafor', 'Priya Nair']);
  assert.deepEqual(peopleFromSources(items, { ownerName: 'Alex Tester', minSeen: 1 }).includes('Jo Bloggs'), true);
  assert.deepEqual(peopleFromSources([]), []);
});

test('sameNameish spots a full name that an existing entry already covers', () => {
  assert.ok(sameNameish('Dana Reyes', 'Dana'));
  assert.ok(sameNameish('dana reyes', 'Reyes Family'));
  assert.ok(!sameNameish('Dana Reyes', 'Daniel Rey'));
  assert.ok(!sameNameish('Jo Li', 'Jo Ann'));
});

test('entitiesPrompt lists facts and titles', () => {
  const p = entitiesPrompt({ facts: [{ subject: 'Dana', text: 'Dana runs the platform review.' }], titles: [{ kind: 'card', place: 'Work › Doing', title: 'Review deck' }] });
  assert.match(p, /- \[Dana\] Dana runs the platform review\./);
  assert.match(p, /- card in "Work › Doing": Review deck/);
  assert.match(entitiesPrompt({ facts: [], titles: [] }), /\(none\)/);
});

test('standingAllowance covers only what names an allowed topic, by whole word and by alias', () => {
  const topics = [
    { id: '1', name: 'Dana Reyes', aliases: ['Dana'], alwaysAllow: true },
    { id: '2', name: 'Marcus', aliases: [], alwaysAllow: false },
  ];
  const named = standingAllowance(topics, true);
  assert.equal(named('Dana\nDana is moving to Lisbon'), true);
  assert.equal(named('You\nLunch with dana reyes on Friday'), true);
  assert.equal(named('Marcus\nMarcus is moving teams'), false);
  // Part of another word is not a mention.
  assert.equal(named('You\nThe Danaher account renews in May'), false);
});

test('standingAllowance covers nothing where it does not apply, or when nothing is allowed', () => {
  const topics = [{ id: '1', name: 'Dana', aliases: [], alwaysAllow: true }];
  // A scheduled reply, or one that reads the web.
  assert.equal(standingAllowance(topics, false)('Dana is moving to Lisbon'), false);
  assert.equal(standingAllowance([{ id: '2', name: 'Marcus', aliases: [], alwaysAllow: false }], true)('Marcus is moving'), false);
  assert.equal(standingAllowance([], true)('anything'), false);
});

test('topicsNamed lists who the held-back texts name, most-named first, up to the limit', () => {
  const topics = [
    { id: '1', name: 'Dana', aliases: [] },
    { id: '2', name: 'Marcus', aliases: [] },
    { id: '3', name: 'Atlas project', aliases: [] },
    { id: '4', name: 'Lisbon', aliases: [] },
  ];
  const texts = ['Marcus and Dana share an office', 'Marcus is moving teams', 'The Atlas project slipped a week'];
  assert.deepEqual(topicsNamed(topics, texts), [{ id: '2', name: 'Marcus' }, { id: '3', name: 'Atlas project' }, { id: '1', name: 'Dana' }]);
  assert.deepEqual(topicsNamed(topics, texts, 1), [{ id: '2', name: 'Marcus' }]);
  assert.deepEqual(topicsNamed(topics, []), []);
  assert.deepEqual(topicsNamed(topics, ['nothing here names anyone']), []);
});

test('likelyDuplicates raises a short name beside its one longer form, near spellings and plurals, by kind', () => {
  const e = (id: string, name: string, kind: 'person' | 'project' | 'topic' = 'person', aliases: string[] = [], distinctFrom: string[] = []) => ({ id, name, kind, aliases, distinctFrom });
  const pairs = likelyDuplicates([e('1', 'Dana'), e('2', 'Dana Reyes'), e('3', 'Marcus'), e('4', 'Markus'), e('5', 'Platform review', 'project'), e('6', 'The Platform Reviews', 'project'), e('7', 'Dana', 'topic')]);
  assert.deepEqual(pairs.map((p) => [p.a, p.b]), [['1', '2'], ['3', '4'], ['5', '6']]);
  assert.equal(pairs[0]!.reason, 'Dana may be short for Dana Reyes.');
});

test('likelyDuplicates leaves a short name alone when two longer ones could be meant, and a pair the owner set apart', () => {
  const e = (id: string, name: string, distinctFrom: string[] = []) => ({ id, name, kind: 'person' as const, aliases: [], distinctFrom });
  assert.deepEqual(likelyDuplicates([e('1', 'Dana'), e('2', 'Dana Reyes'), e('3', 'Dana Kim')]), []);
  assert.deepEqual(likelyDuplicates([e('1', 'Dana', ['2']), e('2', 'Dana Reyes')]), []);
  // Short names differ too easily by one letter to be called the same.
  assert.deepEqual(likelyDuplicates([e('1', 'Dana'), e('2', 'Dona')]), []);
  // An accent left off is the same name.
  assert.equal(likelyDuplicates([e('1', 'Tomas'), e('2', 'Tomás')])[0]?.reason, 'The same name, written slightly differently.');
});

test('mergedAliases keeps every name either went by, once, without the name that stays', () => {
  assert.deepEqual(mergedAliases({ name: 'Dana Reyes', aliases: ['D. Reyes'] }, { name: 'Dana', aliases: ['dana reyes', 'Dee'] }), ['D. Reyes', 'Dana', 'Dee']);
});

test('searchAtlas ranks a name that starts with the letters first, and finds a nickname', () => {
  const n = (id: string, name: string, aliases: string[] = []) => ({ id, name, kind: 'person' as const, factCount: 1, itemCount: 0, aliases });
  const nodes = [n('1', 'Jordan Dana'), n('2', 'Dana Reyes'), n('3', 'Maya', ['Mimi']), n('4', 'Sedan')];
  assert.deepEqual(searchAtlas(nodes, 'dan').map((x) => x.id), ['2', '1', '4']);
  assert.deepEqual(searchAtlas(nodes, 'mim').map((x) => x.id), ['3']);
  assert.deepEqual(searchAtlas(nodes, '  '), []);
});

test('focusAtlas keeps one place, what is joined to it, and the lines among those', () => {
  const n = (id: string) => ({ id, name: id, kind: 'person' as const, factCount: 1, itemCount: 0 });
  const map = { nodes: ['a', 'b', 'c', 'd'].map(n), edges: [{ a: 'a', b: 'b', weight: 1 }, { a: 'b', b: 'c', weight: 1 }, { a: 'c', b: 'd', weight: 1 }, { a: 'a', b: 'c', weight: 2 }] };
  const focused = focusAtlas(map, 'a');
  assert.deepEqual(focused.nodes.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(focused.edges.length, 3);
});

test('layoutAtlas keeps an entry where the owner put it, except on a focused map', () => {
  const n = (id: string, extra: object = {}) => ({ id, name: id, kind: 'person' as const, factCount: 1, itemCount: 0, ...extra });
  const map = { nodes: [n('me', { me: true }), n('a', { pin: { x: 0.25, y: 0.75 } }), n('b')], edges: [{ a: 'me', b: 'a', weight: 1 }, { a: 'a', b: 'b', weight: 1 }] };
  const whole = layoutAtlas(map, 1000, 600);
  assert.deepEqual(whole.get('a'), { x: 250, y: 450 });
  assert.deepEqual(whole.get('me'), { x: 500, y: 300 });
  const focused = layoutAtlas(map, 1000, 600, 'b');
  assert.deepEqual(focused.get('b'), { x: 500, y: 300 });
  assert.notDeepEqual(focused.get('a'), { x: 250, y: 450 });
});

test('relaxAtlas pulls a neighbour toward an entry held somewhere else', () => {
  const n = (id: string) => ({ id, name: id, kind: 'person' as const, factCount: 1, itemCount: 0 });
  const map = { nodes: [n('a'), n('b')], edges: [{ a: 'a', b: 'b', weight: 3 }] };
  const pos = new Map([['a', { x: 900, y: 300 }], ['b', { x: 200, y: 300 }]]);
  for (let i = 0; i < 30; i++) relaxAtlas(map, pos, 1000, 600, new Set(['a']), 6);
  assert.deepEqual(pos.get('a'), { x: 900, y: 300 });
  assert.ok(pos.get('b')!.x > 300);
});

test('recency: what is quiet, what came up this week, and how long ago in words', () => {
  const now = new Date('2026-06-30T12:00:00Z');
  const n = (id: string, lastAt?: string, factCount = 1) => ({ id, name: id, kind: 'person' as const, factCount, itemCount: 0, ...(lastAt ? { lastAt } : {}) });
  const fresh = n('fresh', '2026-06-28T09:00:00Z');
  const month = n('month', '2026-06-10T09:00:00Z');
  const old = n('old', '2026-01-02T09:00:00Z');
  const unknown = n('unknown');
  const me = { ...n('me', '2020-01-01T00:00:00Z'), me: true };
  assert.deepEqual([fresh, month, old, unknown, me].map((x) => atlasQuiet(x, now)), [false, false, true, false, false]);
  assert.deepEqual([fresh, month, old, unknown, me].map((x) => atlasWithin(x, 'week', now)), [true, false, false, false, true]);
  assert.deepEqual([fresh, month, old, unknown].map((x) => atlasWithin(x, 'month', now)), [true, true, false, false]);
  assert.deepEqual([fresh, month, old, unknown].map((x) => atlasAgo(x, now)), ['2 days ago', '2 weeks ago', '5 months ago', '']);
});

test('sortAtlas lists by newest, by most said, or by name, and leaves the owner out', () => {
  const n = (name: string, lastAt: string, factCount: number) => ({ id: name, name, kind: 'person' as const, factCount, itemCount: 0, lastAt });
  const nodes = [n('Priya', '2026-06-01T00:00:00Z', 5), n('dana', '2026-06-20T00:00:00Z', 1), n('Marcus', '2026-03-01T00:00:00Z', 9), { ...n('Me', '2026-06-30T00:00:00Z', 20), me: true }];
  assert.deepEqual(sortAtlas(nodes, 'recent').map((x) => x.name), ['dana', 'Priya', 'Marcus']);
  assert.deepEqual(sortAtlas(nodes, 'most').map((x) => x.name), ['Marcus', 'Priya', 'dana']);
  assert.deepEqual(sortAtlas(nodes, 'name').map((x) => x.name), ['dana', 'Marcus', 'Priya']);
});
