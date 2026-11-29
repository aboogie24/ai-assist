import assert from 'node:assert/strict';
import { test } from 'node:test';
import { infer, readStated, relationKey, RULES, sentence, workOut } from './infer.ts';

const at = new Date('2026-11-02T00:00:00Z');
const fact = (id: string, text: string, sensitivity: 'normal' | 'private' = 'private') => ({ id, subject: 'You', text, sensitivity, updatedAt: at, createdAt: at });
const family = [
  fact('1', 'The owner has three children: Maya (also called Mimi), age 9, Theo, age 5, and Ines, age 3, as of November 2, 2026.'),
  fact('2', 'Rosa is my mother.'),
  fact('3', 'My wife is Ana Reyes.'),
  fact('4', "Leo is Ana Reyes's brother."),
  fact('5', 'I report to Dana.', 'normal'),
  fact('6', 'Marcus reports to Dana.', 'normal'),
  fact('7', 'Dana reports to Priya.'),
  fact('8', "Rosa's mother is Elena."),
  fact('9', 'My sister Carla has two sons, Nico and Sam.'),
];
const said = (texts: string[]) => {
  const known = readStated(texts.map((t, i) => fact(String(i), t)), 'Alex');
  return known.relations.map((r) => sentence(r, known)).sort();
};

test('relationships are read from the ways people write them', () => {
  assert.deepEqual(said(['Rosa is my mother.']), ['Rosa is your mother']);
  assert.deepEqual(said(['My mother Rosa lives in Porto.']), ['Rosa is your mother']);
  assert.deepEqual(said(['my dad is Jorge']), ['Jorge is your father']);
  assert.deepEqual(said(["Alex's wife, Ana, is a doctor."]), ['Ana is your wife']);
  assert.deepEqual(said(["Leo is Ana's brother."]), ['Leo is Ana’s brother']);
  assert.deepEqual(said(['Maya is my daughter.']), ['You are Maya’s parent']);
  assert.deepEqual(said(['I have two kids, Maya and Theo.']), ['You are Maya’s parent', 'You are Theo’s parent']);
  assert.deepEqual(said(['Dana has two sons, Leo and Sam.']), ['Dana is Leo’s parent', 'Dana is Sam’s parent']);
  assert.deepEqual(said(['Ana and Leo are siblings.']), ['Ana is Leo’s sibling']);
  assert.deepEqual(said(['I am married to Ana.']), ['Ana is your partner']);
  assert.deepEqual(said(['The owner reports to Dana.', 'Dana manages Marcus.']), ['Dana is Marcus’s manager', 'Dana is your manager']);
  assert.deepEqual(said(['Carla is my sister-in-law.']), ['Carla is your sister-in-law']);
});

test('ordinary sentences are not mistaken for relationships or ages', () => {
  assert.deepEqual(said(['My mother is very kind.', 'My manager said the launch is in March.', 'Dana is 3 hours late.', 'I like my brother and my sister equally.']), []);
  const known = readStated([fact('1', 'Dana is 3 hours late. The Falcon launch is planned for March 12.')], 'Alex');
  assert.equal(known.births.size, 0);
});

test('the example: a mother and children give a grandmother, and the reasons are kept', () => {
  const { inferred } = workOut(family, 'Alex', new Set(), new Date('2026-12-01T00:00:00Z'));
  const got = inferred.find((i) => i.key === relationKey('rosa', 'grandparent', 'maya'));
  assert.ok(got);
  assert.equal(got.text, 'Rosa is Maya’s grandmother; Maya is Rosa’s grandchild.');
  assert.deepEqual(got.because, ['Rosa is your mother', 'You are Maya’s parent']);
  assert.deepEqual(got.factIds.sort(), ['1', '2']);
});

test('the rules chain: in-laws, aunts, cousins, great-grandparents, colleagues', () => {
  const texts = workOut(family, 'Alex').inferred.map((i) => i.text);
  for (const want of [
    'Elena is your grandmother; you are Elena’s grandchild.',
    'Elena is Maya’s great-grandmother; Maya is Elena’s great-grandchild.',
    'Maya is Theo’s sibling.',
    'Carla is Maya’s aunt; Maya is Carla’s niece or nephew.',
    'You are Nico’s aunt or uncle; Nico is your nephew.',
    'Maya is Nico’s cousin.',
    'Rosa is Ana Reyes’s mother-in-law; Ana Reyes is Rosa’s daughter-in-law.',
    'Leo is your brother-in-law.',
    'Priya is your manager\'s manager; you are Priya’s report once removed.',
    'Marcus is your colleague.',
  ])
    assert.ok(texts.includes(want), want);
  // Nothing is concluded about a person and themselves, and nothing stated is repeated as inferred.
  assert.ok(!texts.some((t) => /^(\S+) is \1’s/.test(t)));
  assert.ok(!texts.includes('Rosa is your mother; you are Rosa’s child.'));
});

test('a conclusion is private when anything it rests on is private', () => {
  const { inferred } = workOut(family, 'Alex');
  // Both "reports to Dana" memories are normal.
  assert.equal(inferred.find((i) => i.text === 'Marcus is your colleague.')?.sensitivity, 'normal');
  // "Dana reports to Priya" is private.
  assert.equal(inferred.find((i) => i.text.startsWith('Priya is your manager'))?.sensitivity, 'private');
  assert.equal(inferred.find((i) => i.text.startsWith('Rosa is Maya'))?.sensitivity, 'private');
});

test('a refused conclusion is not drawn again, and neither is what depended on it', () => {
  const refused = new Set([relationKey('rosa', 'grandparent', 'maya')]);
  const texts = workOut(family, 'Alex', refused).inferred.map((i) => i.text);
  assert.ok(!texts.some((t) => t.startsWith('Rosa is Maya’s grandmother')));
  assert.ok(!texts.some((t) => t.startsWith('Elena is Maya’s great-grandmother')));
  assert.ok(texts.some((t) => t.startsWith('Rosa is Theo’s grandmother')));
});

test('ages move on: a stated age becomes a birth year and an age now', () => {
  const soon = workOut(family, 'Alex', new Set(), new Date('2026-12-01T00:00:00Z')).inferred.find((i) => i.key === 'age:maya');
  assert.equal(soon?.text, 'Maya was born around 2017, and is about 9 now.');
  const later = workOut(family, 'Alex', new Set(), new Date('2029-06-01T00:00:00Z')).inferred.find((i) => i.key === 'age:maya');
  assert.equal(later?.text, 'Maya was born around 2017, so is about 11 or 12 now, not 9.');
  assert.deepEqual(later?.because, ['Maya was 9 as of November 2026']);
  assert.ok(!workOut(family, 'Alex', new Set(['age:maya'])).inferred.some((i) => i.key === 'age:maya'));
});

test('inference stops, and symmetric relations have one key', () => {
  assert.equal(relationKey('theo', 'sibling', 'maya'), relationKey('maya', 'sibling', 'theo'));
  assert.notEqual(relationKey('rosa', 'parent', 'me'), relationKey('me', 'parent', 'rosa'));
  const known = readStated(family, 'Alex');
  const once = infer(known.relations);
  assert.ok(once.length > 20 && once.length < 80);
  assert.equal(new Set(once.map((r) => r.key)).size, once.length);
  assert.ok(RULES.length >= 9);
  assert.deepEqual(infer([]), []);
});
