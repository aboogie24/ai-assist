import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AddCard, boardBlock, fromTrello, cardLine, cardPlace, cardText, LIST_CARDS, orderCards, pickNamed, readChecklist, reorder, tickSteps, UpdateCard, type CardLine } from './board.ts';

const NY = 'America/New_York';
const now = new Date('2026-12-19T15:00:00Z');
const card = (over: Partial<CardLine> = {}): CardLine => ({ id: 'abcdef12-0000-4000-8000-000000000000', title: 'Get quotes for the fence', board: 'Home projects', list: 'To do', finished: false, dueAt: null, allDay: false, checklist: [], ...over });

test('a board or list is found by its name whatever the case, or by the only name that fits', () => {
  const lists = [{ name: 'To do' }, { name: 'Doing' }, { name: 'Done' }];
  assert.equal(pickNamed(lists, 'doing', 'list'), lists[1]);
  assert.equal(pickNamed(lists, ' TO  DO ', 'list'), lists[0]);
  assert.equal(pickNamed(lists, 'to', 'list'), lists[0]);
  // "do" starts two names, so she is told which rather than one being guessed.
  assert.match(pickNamed(lists, 'do', 'list') as string, /more than one list: "Doing", "Done"/);
  assert.match(pickNamed(lists, 'Waiting', 'list') as string, /no list called "Waiting".*"To do", "Doing", "Done"/);
  assert.match(pickNamed([], 'Work', 'board') as string, /no board yet/);
  assert.match(pickNamed([{ name: 'Work' }, { name: 'work' }], 'Work', 'board') as string, /More than one board/);
});

test('moving a card puts it at the place asked for, or at the bottom', () => {
  assert.deepEqual(reorder(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(reorder(['a', 'b', 'c'], 'a'), ['b', 'c', 'a']);
  assert.deepEqual(reorder(['a', 'b'], 'x', 1), ['a', 'x', 'b']);
  assert.deepEqual(reorder(['a', 'b'], 'x', 99), ['a', 'b', 'x']);
  assert.deepEqual(reorder([], 'x', 3), ['x']);
});

test('a checklist that cannot be read is no checklist, and steps are ticked by their wording', () => {
  assert.deepEqual(readChecklist('not json'), []);
  assert.deepEqual(readChecklist('{"text":"x"}'), []);
  assert.deepEqual(readChecklist('[{"text":"Call two firms","done":1},{"nope":true}]'), [{ text: 'Call two firms', done: true }]);
  const list = [{ text: 'Call two firms', done: false }, { text: 'Compare prices', done: false }];
  const ticked = tickSteps(list, ['compare', 'Sign the contract'], true);
  assert.deepEqual(ticked.checklist, [{ text: 'Call two firms', done: false }, { text: 'Compare prices', done: true }]);
  assert.deepEqual(ticked.missing, ['Sign the contract']);
  assert.equal(list[1]!.done, false, 'the list given is left alone');
  assert.equal(cardText('Ask about cedar.', ticked.checklist), 'Ask about cedar.\n\nSteps:\n- [ ] Call two firms\n- [x] Compare prices');
  assert.equal(cardText('', []), '');
});

test('a card reads with where it is, when it is due and how far its steps are', () => {
  assert.equal(cardPlace('Home projects', 'To do'), 'Home projects › To do');
  assert.equal(cardLine(card(), now, NY), '- [abcdef12] Get quotes for the fence (Home projects › To do)');
  const due = card({ dueAt: new Date('2026-12-18T05:00:00Z'), allDay: true, checklist: [{ text: 'a', done: true }, { text: 'b', done: false }] });
  assert.equal(cardLine(due, now, NY), '- [abcdef12] Get quotes for the fence (Home projects › To do; OVERDUE, was due 2026-12-18; 1 of 2 steps done)');
  // A finished card is not called overdue.
  assert.match(cardLine({ ...due, list: 'Done', finished: true }, now, NY), /Done; due 2026-12-18;/);
  assert.match(cardLine(card({ dueAt: new Date('2026-12-21T14:30:00Z') }), now, NY), /due 2026-12-21 09:30\)/);
  assert.deepEqual(orderCards([card({ id: 'none' }), card({ id: 'late', dueAt: new Date('2027-01-01T00:00:00Z') }), card({ id: 'soon', dueAt: new Date('2026-12-20T00:00:00Z') })]).map((c) => c.id), ['soon', 'late', 'none']);
});

test('what she is told about the board: how to use it when she may, and only what is on it when she may not', () => {
  const boards = [{ name: 'Home projects', lists: [{ name: 'To do', done: false, count: 3 }, { name: 'Done', done: true, count: 2 }] }];
  const can = boardBlock({ boards, cards: [card()], more: 4, withheldPrivate: 1, canChange: true, trello: true, now, zone: NY });
  assert.match(can, /do it at once and without a card to confirm/);
  assert.match(can, /Home projects: To do \(3\) · Done \(2, finished\)/);
  assert.match(can, /\[abcdef12\] Get quotes for the fence/);
  assert.match(can, new RegExp(`and 4 more not shown\\. Call ${LIST_CARDS}`));
  assert.match(can, /1 private card is on the board and not shown to you here/);
  assert.match(can, /This is not Trello/);
  assert.match(can, /You cannot delete a card/);
  const cannot = boardBlock({ boards, cards: [card()], more: 4, withheldPrivate: 0, canChange: false, trello: false, now, zone: NY });
  assert.match(cannot, /read their own board here but not change it/);
  assert.doesNotMatch(cannot, new RegExp(LIST_CARDS));
  assert.doesNotMatch(cannot, /Trello/);
  const empty = boardBlock({ boards: [], cards: [], more: 0, withheldPrivate: 0, canChange: true, trello: false, now, zone: NY });
  assert.match(empty, /They have no board yet\./);
  assert.match(empty, /makes a first one called "My board" with To do, Doing, Done/);
});

test('her tools refuse a change that says two things at once, or nothing', () => {
  assert.equal(AddCard.safeParse({ title: '  Paint the hallway ', due: '2026-12-21' }).success, true);
  assert.equal(AddCard.safeParse({ title: 'x', due: 'Monday' }).success, false);
  assert.equal(AddCard.safeParse({ title: '' }).success, false);
  assert.equal(UpdateCard.safeParse({ card: 'abcdef12' }).success, false);
  assert.equal(UpdateCard.safeParse({ card: 'abcdef12', done: true, archive: true }).success, false);
  assert.equal(UpdateCard.safeParse({ card: 'abcdef12', done: true, list: 'Doing' }).success, false);
  assert.equal(UpdateCard.safeParse({ card: 'abcdef12', list: 'Doing', due: 'none', check: ['Call two firms'] }).success, true);
});

test('a Trello board is cut to what a board here holds, and what did not fit is said', () => {
  const lists = Array.from({ length: 14 }, (_, i) => ({ id: `l${i}`, name: i === 1 ? ' done ' : `List ${i}` }));
  const steps = Array.from({ length: 32 }, (_, i) => ({ text: `Step ${i}`, done: i === 0 }));
  const copy = fromTrello({
    lists,
    cards: [
      { listId: 'l0', title: '  Renew passport ', notes: 'Photos are in the drawer.', labels: ['Paperwork', 'Soon'], dueAt: new Date('2026-12-23T05:00:00Z'), checklist: steps },
      { listId: 'l0', title: '', notes: 'x'.repeat(5000), labels: [], dueAt: null, checklist: [] },
      { listId: 'l1', title: 'Fix the gate latch', notes: '', labels: [], dueAt: null, checklist: [] },
      { listId: 'l13', title: 'On a list that did not fit', notes: '', labels: [], dueAt: null, checklist: [] },
      { listId: 'gone', title: 'On a closed list', notes: '', labels: [], dueAt: null, checklist: [] },
    ],
  });
  assert.equal(copy.lists.length, 12);
  assert.deepEqual(copy.lists.map((l) => l.done).slice(0, 3), [false, true, false]);
  assert.equal(copy.lists[1]!.name, 'done');
  const [first, second] = copy.lists[0]!.cards;
  assert.equal(first!.title, 'Renew passport');
  assert.equal(first!.notes, 'Photos are in the drawer.\n\nLabels: Paperwork, Soon');
  assert.equal(first!.checklist.length, 30);
  assert.deepEqual(first!.checklist[0], { text: 'Step 0', done: true });
  assert.equal(first!.dueAt?.toISOString(), '2026-12-23T05:00:00.000Z');
  assert.equal(second!.title, '(untitled)');
  assert.equal(second!.notes.length, 4000);
  assert.equal(copy.lists.flatMap((l) => l.cards).length, 3);
  assert.deepEqual(copy.left, ['2 lists past the first 12', 'the end of the notes on 1 card', 'steps past the first 30 on 1 card']);
  assert.deepEqual(fromTrello({ lists: [], cards: [] }), { lists: [], left: [] });
});
