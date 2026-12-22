import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { hashToken } from './auth.ts';
import { bearerAccessToken, boardText, cardDetail, createServed, memoriesText, newAccessToken, routinesText, SERVED_TOOLS, tasksText, tokenNameProblem, type Reader, type ServedCard, type ServedMemory, type ServedTask } from './mcp-serve.ts';

const NY = 'America/New_York';
const now = new Date('2026-12-10T17:00:00Z');
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;

const task = (n: number, text: string, more: Partial<ServedTask> = {}): ServedTask => ({ id: id(n), text, dueAt: null, allDay: false, remindAt: null, repeat: 'none', snoozedUntil: null, sensitivity: 'normal', ...more });
const card = (n: number, title: string, more: Partial<ServedCard> = {}): ServedCard => ({ id: id(n), title, notes: '', board: 'Home', list: 'To do', finished: false, dueAt: null, allDay: false, checklist: [], sensitivity: 'normal', ...more });
const memory = (n: number, text: string, more: Partial<ServedMemory> = {}): ServedMemory => ({ id: id(n), text, subject: 'You', updatedAt: new Date(now.getTime() - n * 60_000), sensitivity: 'normal', ...more });
const boards = [{ name: 'Home', lists: [{ name: 'To do', done: false }, { name: 'Done', done: true }] }];

test('an access token is recognisable, never a session token, and only its hash need be kept', () => {
  const token = newAccessToken();
  assert.match(token, /^nfro_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newAccessToken(), token);
  assert.equal(bearerAccessToken(`Bearer ${token}`), token);
  assert.equal(hashToken(token).length, 64);
  // A session token, a cookie-style value, a cut-off token and no header at all are all refused.
  assert.equal(bearerAccessToken('Bearer dGhpcy1pcy1hLXNlc3Npb24tdG9rZW4tbm90LWFuLWFjY2Vzcy1vbmU'), null);
  assert.equal(bearerAccessToken(`Bearer ${token.slice(0, -1)}`), null);
  assert.equal(bearerAccessToken(`Bearer ${token}x`), null);
  assert.equal(bearerAccessToken(token), null);
  assert.equal(bearerAccessToken(`Basic ${token}`), null);
  assert.equal(bearerAccessToken(undefined), null);
});

test('a token needs a name that can be shown', () => {
  assert.equal(tokenNameProblem('Hermes'), null);
  assert.ok(tokenNameProblem('  '));
  assert.ok(tokenNameProblem('x'.repeat(61)));
  assert.ok(tokenNameProblem('a\nb'));
});

test('private tasks are counted and never shown', () => {
  const text = tasksText([task(1, 'Renew the car tax', { dueAt: new Date('2026-12-09T05:00:00Z'), allDay: true }), task(2, 'A private errand', { sensitivity: 'private' }), task(3, 'Water the plants')], now, NY);
  assert.match(text, /\[11111111\] Renew the car tax \(OVERDUE, was due 2026-12-09\)/);
  assert.match(text, /Water the plants/);
  assert.doesNotMatch(text, /private errand/);
  assert.match(text, /1 more task is marked private and not shown here\./);
  assert.equal(tasksText([], now, NY), 'There are no open tasks to show.');
  assert.match(tasksText([task(2, 'Hidden', { sensitivity: 'private' }), task(4, 'Also hidden', { sensitivity: 'private' })], now, NY), /^There are no open tasks to show\.\n\n2 more tasks are marked private/);
});

test('the board lists its cards without private ones, and narrows to a board or a list', () => {
  const cards = [card(1, 'Fix the gate'), card(2, 'A private card', { sensitivity: 'private' }), card(3, 'Paint the fence', { list: 'Done', finished: true, checklist: [{ text: 'Buy paint', done: true }] })];
  const all = boardText({ boards, cards, now, zone: NY });
  assert.match(all, /- Home: To do, Done \(finished\)/);
  assert.match(all, /\[11111111\] Fix the gate \(Home › To do\)/);
  assert.match(all, /Paint the fence \(Home › Done; 1 of 1 steps done\)/);
  assert.doesNotMatch(all, /private card/);
  assert.match(all, /1 more card is marked private/);
  const done = boardText({ boards, cards, board: 'home', list: 'done', now, zone: NY });
  assert.match(done, /Paint the fence/);
  assert.doesNotMatch(done, /Fix the gate/);
  assert.doesNotMatch(done, /marked private/);
  assert.match(boardText({ boards, cards, board: 'Work', now, zone: NY }), /There is no board called "Work"/);
  assert.equal(boardText({ boards: [], cards: [], now, zone: NY }), 'There is no board yet.');
});

test('a private card answers exactly as one that does not exist', () => {
  const cards = [card(1, 'Fix the gate', { notes: 'The hinge is loose.', checklist: [{ text: 'Buy screws', done: false }] }), card(2, 'A private card', { sensitivity: 'private', notes: 'Secret notes.' })];
  const open = cardDetail(cards, '[11111111]', now, NY);
  assert.match(open, /^\[11111111\] Fix the gate \(Home › To do; 0 of 1 steps done\)/);
  assert.match(open, /The hinge is loose\./);
  assert.match(open, /- \[ \] Buy screws/);
  const hidden = cardDetail(cards, '22222222', now, NY);
  const missing = cardDetail(cards, '99999999', now, NY);
  assert.doesNotMatch(hidden, /Secret|private/);
  assert.equal(hidden.replace('22222222', 'X'), missing.replace('99999999', 'X'));
  // Its whole id does no better, and a code too short to mean one card finds nothing.
  assert.match(cardDetail(cards, id(2), now, NY), /^There is no card/);
  assert.match(cardDetail(cards, '1', now, NY), /^There is no card/);
});

test('memories are searched by word, private ones never, and a search does not count them', () => {
  const rows = [memory(1, 'Allergic to penicillin', { sensitivity: 'private' }), memory(2, 'Likes hiking in the hills'), memory(3, 'Works as a plumber', { subject: 'Sam' }), memory(4, 'Went hiking last spring')];
  const recent = memoriesText(rows, undefined);
  assert.match(recent, /^Most recent memories:\n- You: Likes hiking in the hills\n- Sam: Works as a plumber/);
  assert.doesNotMatch(recent, /penicillin/);
  assert.match(recent, /1 more memory is marked private/);
  const found = memoriesText(rows, 'hiking');
  assert.match(found, /Likes hiking/);
  assert.match(found, /Went hiking/);
  assert.doesNotMatch(found, /plumber|private/);
  // Asking for the private one by its own words finds nothing and says the same as any other miss.
  const probe = memoriesText(rows, 'penicillin allergic');
  assert.doesNotMatch(probe, /Allergic/);
  assert.equal(probe.replace('penicillin allergic', 'X'), memoriesText(rows, 'zebra').replace('zebra', 'X'));
  assert.equal(memoriesText([], undefined), 'Nothing is remembered yet.');
});

test('routines say when they run', () => {
  const text = routinesText([{ text: 'Tell me the weather', cadence: 'daily', weekday: null, at: '07:00', enabled: true }, { text: 'List the week', cadence: 'weekly', weekday: 5, at: '16:30', enabled: false }], NY);
  assert.match(text, /- every day at 07:00: Tell me the weather/);
  assert.match(text, /- every Friday at 16:30 \(switched off\): List the week/);
  assert.equal(routinesText([], NY), 'There are no routines.');
});

test('over MCP: every tool is marked read-only, answers, and is recorded', async () => {
  const called: string[] = [];
  const reader: Reader = {
    zone: NY,
    tasks: async () => [task(1, 'Renew the car tax'), task(2, 'A private errand', { sensitivity: 'private' })],
    board: async () => ({ boards, cards: [card(1, 'Fix the gate', { notes: 'The hinge is loose.' }), card(2, 'A private card', { sensitivity: 'private' })] }),
    memories: async () => [memory(1, 'Allergic to penicillin', { sensitivity: 'private' }), memory(2, 'Likes hiking')],
    routines: async () => [],
  };
  const server = createServed(reader, { ownerName: 'Sam', onCall: (t) => called.push(t), now: () => now });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...SERVED_TOOLS].sort());
    for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
    const text = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text;
    const everything = [await text('tasks'), await text('board'), await text('board', { list: 'To do' }), await text('card', { code: '11111111' }), await text('card', { code: '22222222' }), await text('memories'), await text('memories', { query: 'penicillin' }), await text('routines')].join('\n');
    assert.match(everything, /Renew the car tax/);
    assert.match(everything, /The hinge is loose\./);
    assert.match(everything, /Likes hiking/);
    assert.doesNotMatch(everything, /private errand|A private card|Allergic/);
    assert.deepEqual(called, ['tasks', 'board', 'board', 'card', 'card', 'memories', 'memories', 'routines']);
    // An argument of the wrong kind is refused, not passed on.
    const bad = await client.callTool({ name: 'card', arguments: { code: 7 } }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
