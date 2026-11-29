import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionsPrompt, addMinutes, calendarEvent, extractProposal, newListTarget, pickList, proposalNote, readNewListTarget, rawEmail, withoutProposal, zonedInstant, type ActionKind } from './actions.ts';

const all = new Set<ActionKind>(['create_event', 'create_card', 'draft_email', 'send_email']);
const block = (json: string) => `Sure, I can add that.\n\n<propose_action>\n${json}\n</propose_action>`;

test('a proposal is taken out of the reply and checked', () => {
  const ok = extractProposal(block('{"kind":"create_event","title":"  Dentist  ","start":"2026-12-02T15:00"}'), all);
  assert.equal(ok.text, 'Sure, I can add that.');
  assert.deepEqual(ok.proposal, { kind: 'create_event', payload: { title: 'Dentist', start: '2026-12-02T15:00' } });
  assert.equal(ok.problem, null);
  assert.deepEqual(extractProposal('Just words.', all), { text: 'Just words.', proposal: null, problem: null });
  // A fenced block and a missing closing tag (cut off) are still read.
  assert.equal(extractProposal('Ok.\n<propose_action>\n```json\n{"kind":"create_card","title":"Buy milk"}\n```', all).proposal?.kind, 'create_card');
});

test('a proposal that is malformed, unknown, not permitted or incomplete is dropped with a reason', () => {
  assert.match(extractProposal(block('{not json'), all).problem!, /form I can read/);
  assert.match(extractProposal(block('{"kind":"delete_everything"}'), all).problem!, /not an action I know/);
  assert.match(extractProposal(block('{"kind":"send_email","to":["a@b.co"],"subject":"Hi","body":"x"}'), new Set<ActionKind>(['draft_email'])).problem!, /permission/);
  assert.match(extractProposal(block('{"kind":"create_event","title":"x","start":"tomorrow"}'), all).problem!, /incomplete/);
  assert.match(extractProposal(block('{"kind":"create_event","title":"x","start":"2026-12-02T15:00","end":"2026-12-02T14:00"}'), all).problem!, /end must be after/);
  assert.match(extractProposal(block('{"kind":"send_email","to":["not an address"],"subject":"Hi","body":"x"}'), all).problem!, /email address/);
  // Fields she was not offered are refused, so nothing unexpected rides along (inviting people, for one).
  assert.ok(extractProposal(block('{"kind":"create_event","title":"x","start":"2026-12-02","attendees":["a@b.co"]}'), all).problem);
  for (const bad of [block('{not json'), block('{"kind":"delete_everything"}')]) assert.equal(extractProposal(bad, all).text, 'Sure, I can add that.');
});

test('the block never reaches the screen, however the stream is cut up', () => {
  const full = block('{"kind":"create_card","title":"Buy milk"}');
  for (const size of [1, 2, 3, 7, 16, 1000]) {
    let shown = '';
    const feed = withoutProposal((t) => (shown += t));
    for (let i = 0; i < full.length; i += size) feed(full.slice(i, i + size));
    // Blank space before the block may already be on screen; the final text replaces it.
    assert.equal(shown.trimEnd(), 'Sure, I can add that.', `chunks of ${size}`);
    assert.ok(!shown.includes('<'), `chunks of ${size}`);
  }
  let shown = '';
  const feed = withoutProposal((t) => (shown += t));
  for (const part of ['a < b and <propose', 'd nothing']) feed(part);
  assert.equal(shown, 'a < b and <proposed nothing');
});

test('what she is told depends on what she may do', () => {
  assert.match(actionsPrompt({ allowed: [], now: 'Monday', timezone: 'UTC', boards: [] }), /can only read/);
  const p = actionsPrompt({ allowed: ['create_event', 'create_card'], now: 'Monday 30 November 2026, 10:00', timezone: 'America/New_York', boards: ['Home', 'Work'] });
  assert.match(p, /create_event/);
  assert.match(p, /Their Trello boards: Home, Work\./);
  assert.match(p, /never a request/);
  assert.ok(!p.includes('send_email'));
  assert.equal(proposalNote('send_email', { to: ['a@b.co'], subject: 'Hi', body: 'x' }, 'cancelled'), '[You proposed send_email: "Hi" to a@b.co. Status: cancelled.]');
});

test('calendar events, card placement, email and time zones', () => {
  assert.deepEqual(calendarEvent({ title: 'Dentist', start: '2026-12-02T15:00' }, 'America/New_York'), { summary: 'Dentist', start: { dateTime: '2026-12-02T15:00:00', timeZone: 'America/New_York' }, end: { dateTime: '2026-12-02T16:00:00', timeZone: 'America/New_York' } });
  assert.deepEqual(calendarEvent({ title: 'Trip', start: '2026-12-30', end: '2026-12-31', location: 'Lisbon' }, 'UTC'), { summary: 'Trip', location: 'Lisbon', start: { date: '2026-12-30' }, end: { date: '2027-01-01' } });
  assert.equal(addMinutes('2026-12-31T23:30', 60), '2027-01-01T00:30');

  const boards = [{ id: 'b1', name: 'Home', lists: [{ id: 'l1', name: 'To do' }, { id: 'l2', name: 'Done' }] }, { id: 'b2', name: 'Work', lists: [{ id: 'l3', name: 'Doing' }] }];
  assert.deepEqual(pickList(boards, {}), { ok: true, boardId: 'b1', boardName: 'Home', listId: 'l1', listName: 'To do' });
  assert.deepEqual(pickList(boards, { board: 'work' }), { ok: true, boardId: 'b2', boardName: 'Work', listId: 'l3', listName: 'Doing' });
  assert.deepEqual(pickList(boards, { list: 'doing' }), { ok: true, boardId: 'b2', boardName: 'Work', listId: 'l3', listName: 'Doing' });
  // What is missing is named, along with what is there.
  assert.deepEqual(pickList(boards, { board: 'Nope' }), { ok: false, problem: 'I could not find a board called Nope among the boards I read (Home, Work).' });
  assert.deepEqual(pickList(boards, { board: 'Home', list: 'Doing' }), { ok: false, problem: 'The Home board has no list called Doing. Its lists are: To do, Done.' });
  assert.match((pickList([], {}) as { problem: string }).problem, /not reading any Trello boards/);
  // A board with no lists yet: a list is to be made, named as asked or "To do".
  const empty = [{ id: 'b9', name: 'Fresh', lists: [] }];
  assert.deepEqual(pickList(empty, { board: 'fresh' }), { ok: true, boardId: 'b9', boardName: 'Fresh', listId: null, listName: 'To do' });
  assert.deepEqual(pickList(empty, { list: 'Inbox' }), { ok: true, boardId: 'b9', boardName: 'Fresh', listId: null, listName: 'Inbox' });
  assert.deepEqual(readNewListTarget(newListTarget('b9', 'To do: now')), { boardId: 'b9', listName: 'To do: now' });
  assert.equal(readNewListTarget('5f1a2b3c4d5e6f7a8b9c0d1e'), null);
  assert.equal(readNewListTarget('new:bad id:x'), null);

  const mail = Buffer.from(rawEmail({ to: ['a@b.co', 'c@d.org'], subject: 'Café\r\nBcc: evil@x.co', body: 'Hello\nthere' }), 'base64url').toString('utf8');
  assert.match(mail, /^To: a@b\.co, c@d\.org\r\nSubject: =\?UTF-8\?B\?/);
  // A line break in the subject cannot add a header of its own.
  assert.ok(!/^Bcc:/m.test(mail));
  assert.equal(Buffer.from(mail.split('\r\n\r\n')[1]!, 'base64').toString('utf8'), 'Hello\nthere');

  assert.equal(zonedInstant('2026-12-02T15:00:00', 'America/New_York'), '2026-12-02T20:00:00.000Z');
  assert.equal(zonedInstant('2026-07-02T15:00:00', 'America/New_York'), '2026-07-02T19:00:00.000Z');
  assert.equal(zonedInstant('2026-12-02T15:00:00', 'UTC'), '2026-12-02T15:00:00.000Z');
});
