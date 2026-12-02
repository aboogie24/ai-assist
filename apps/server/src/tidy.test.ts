import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidateGroups, fromVerdicts, groupKey, modelMayRead, ruleMerge, similarity, tidyPrompt, type TidyFact } from './tidy.ts';

const NOW = new Date(2026, 11, 1);
const fact = (id: string, subject: string, text: string, sensitivity: 'normal' | 'private' = 'normal', daysAgo = 1): TidyFact => ({ id, subject, text, sensitivity, updatedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) });

test('similarity is shared words over all words, ignoring case and small words', () => {
  assert.equal(similarity('Prefers deep work before noon', 'prefers deep work before noon.'), 1);
  assert.equal(similarity('Runs on Tuesdays', 'Likes oat milk'), 0);
  assert.ok(similarity('Runs on Tuesday mornings', 'Runs on Thursday mornings') < 0.85);
});

test('candidateGroups pairs memories about the same subject that overlap, and never across subjects', () => {
  const groups = candidateGroups(
    [
      fact('a', 'You', 'Prefers deep work before noon', 'normal', 30),
      fact('b', 'You', 'Prefers deep work before noon every day', 'normal', 2),
      fact('c', 'Dana', 'Prefers deep work before noon', 'private', 2),
      fact('d', 'You', 'Likes oat milk'),
    ],
    NOW,
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.kind, 'same');
  assert.deepEqual(groups[0]!.facts.map((f) => f.id), ['b', 'a']);
  assert.equal(groups[0]!.key, groupKey(['a', 'b']));
});

test('candidateGroups follows the joins: a~b and b~c make one set', () => {
  const groups = candidateGroups(
    [
      fact('a', 'Home lab', 'The cluster runs on three Proxmox nodes'),
      fact('b', 'Home lab', 'The cluster runs on three Proxmox nodes in the garage'),
      fact('c', 'Home lab', 'Three Proxmox nodes in the garage run the cluster and backups'),
    ],
    NOW,
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.facts.length, 3);
});

test('candidateGroups offers many old normal memories about one subject, and leaves private and recent ones out', () => {
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india'];
  const old = words.map((w, i) => fact(`o${i}`, 'Garden', `Planted ${w} beside the ${w}house`, 'normal', 300 + i));
  const groups = candidateGroups([...old, fact('p', 'Garden', 'Owes the nursery money for kilo', 'private', 400), fact('r', 'Garden', 'Ordered lima seeds', 'normal', 3)], NOW);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.kind, 'old');
  assert.equal(groups[0]!.facts.length, 9);
  assert.ok(groups[0]!.facts.every((f) => f.id.startsWith('o')));
  // Seven is not enough to bother with.
  assert.deepEqual(candidateGroups(old.slice(0, 7), NOW), []);
});

test('ruleMerge settles only sets that say the same thing in nearly the same words, keeping the newest wording', () => {
  const same = candidateGroups([fact('a', 'You', 'Prefers deep work before noon.', 'normal', 30), fact('b', 'You', 'prefers deep work before noon', 'normal', 2)], NOW)[0]!;
  assert.deepEqual(ruleMerge(same), { text: 'prefers deep work before noon' });
  const differ = candidateGroups([fact('a', 'You', 'Runs with the club on Tuesday mornings'), fact('b', 'You', 'Runs with the club on Thursday mornings')], NOW)[0]!;
  assert.equal(ruleMerge(differ), null);
});

test('a set holding a private memory may not be read by a model', () => {
  const [group] = candidateGroups([fact('a', 'Dana', 'Dana runs with the club on Tuesday mornings', 'private'), fact('b', 'Dana', 'Dana runs with the club on Thursday mornings', 'private')], NOW);
  assert.equal(modelMayRead(group!), false);
  assert.equal(ruleMerge(group!), null);
});

test('fromVerdicts trusts nothing: unknown groups, repeats and empty merges are dropped or closed', () => {
  const groups = candidateGroups(
    [
      fact('a', 'You', 'Runs with the club on Tuesday mornings'),
      fact('b', 'You', 'Runs with the club on Thursday mornings'),
      fact('c', 'Home lab', 'The cluster runs on three Proxmox nodes'),
      fact('d', 'Home lab', 'The cluster runs on three Proxmox nodes in the garage'),
    ],
    NOW,
  );
  assert.equal(groups.length, 2);
  const out = fromVerdicts(
    groups,
    [
      { group: 1, verdict: 'conflict', text: 'ignored' },
      { group: 1, verdict: 'merge', text: 'a repeat' },
      { group: 2, verdict: 'merge', text: '  The cluster runs on three\nProxmox nodes in the garage  ' },
      { group: 9, verdict: 'merge', text: 'no such group' },
    ],
    (t) => t,
  );
  assert.deepEqual(out.map((p) => [p.kind, p.open, p.text]), [['conflict', true, ''], ['merge', true, 'The cluster runs on three Proxmox nodes in the garage']]);
  // A merge with nothing in it, and a "leave", are remembered as closed so the set is not paid for again.
  const closed = fromVerdicts(groups, [{ group: 1, verdict: 'merge', text: '   ' }, { group: 2, verdict: 'leave', text: '' }], (t) => t);
  assert.deepEqual(closed.map((p) => p.open), [false, false]);
});

test('tidyPrompt numbers the groups and dates each memory', () => {
  const groups = candidateGroups([fact('a', 'You', 'Runs with the club on Tuesday mornings'), fact('b', 'You', 'Runs with the club on Thursday mornings')], NOW);
  const prompt = tidyPrompt(groups, '2026-12-01');
  assert.match(prompt, /^Group 1 \(similar; about You\):$/m);
  assert.match(prompt, /^- \[2026-11-\d\d\] Runs with the club on Tuesday mornings$/m);
});
