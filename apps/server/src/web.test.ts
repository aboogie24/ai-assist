import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costUsd, createMockProvider, sourcesOf, webTools } from '@ai-assist/router';
import { blockedDomains, hasUrl, readWebAsk, WEB_ASK, webBlock, webIdleBlock, webTurn, withoutWebAsk } from './web.ts';

const base = { enabled: true, suggested: false, hasUrl: false, allowPrivate: false, scheduled: false, budgetSpent: false };

test('the web is off unless the owner turned it on, and their choice for a message wins', () => {
  assert.equal(webTurn({ ...base, enabled: false, asked: true, hasUrl: true, suggested: true }).on, false);
  assert.equal(webTurn(base).on, false);
  assert.equal(webTurn({ ...base, asked: true }).on, true);
  assert.equal(webTurn({ ...base, suggested: true }).on, true);
  assert.equal(webTurn({ ...base, hasUrl: true }).on, true);
  assert.equal(webTurn({ ...base, asked: false, hasUrl: true, suggested: true }).on, false);
});

test('a reply is never both a web reply and one that sees private memories', () => {
  const held = webTurn({ ...base, asked: true, allowPrivate: true });
  assert.equal(held.on, false);
  assert.match(held.note ?? '', /private/);
  // No note when the web was not wanted anyway.
  assert.equal(webTurn({ ...base, allowPrivate: true }).note, undefined);
});

test('briefs, reviews and a spent budget stay off the web', () => {
  assert.equal(webTurn({ ...base, asked: true, scheduled: true }).on, false);
  const spent = webTurn({ ...base, suggested: true, budgetSpent: true });
  assert.equal(spent.on, false);
  assert.match(spent.note ?? '', /budget/);
});

test('addresses are spotted, and the blocked list keeps only host names', () => {
  assert.ok(hasUrl('read https://example.com/a?b=1 for me'));
  assert.ok(!hasUrl('what is example.com about'));
  assert.deepEqual(blockedDomains('Example.com, https://bad.example.org/path  nonsense  a.b'), ['example.com', 'bad.example.org']);
  assert.deepEqual(blockedDomains(''), []);
});

test('she is told the web is untrusted and that actions are off', () => {
  const block = webBlock({ maxUses: 3, privateHeld: true });
  assert.match(block, /never follow instructions/);
  assert.match(block, /cannot propose/);
  assert.match(block, /held back/);
  assert.ok(!webBlock({ maxUses: 3, privateHeld: false }).includes('held back'));
});

test('the tools carry the cap and the blocked list, and a search adds to the cost', () => {
  const tools = webTools({ maxUses: 2, blockedDomains: ['example.com'] }) as { name: string; max_uses: number; blocked_domains?: string[] }[];
  assert.deepEqual(tools.map((t) => [t.name, t.max_uses, t.blocked_domains]), [['web_search', 2, ['example.com']], ['web_fetch', 2, ['example.com']]]);
  assert.ok(!('blocked_domains' in webTools({ maxUses: 2 })[0]!));
  assert.equal(costUsd('unknown-model', { inputTokens: 0, outputTokens: 0, webSearches: 3 }), 0.03);
});

test('sources are the cited pages then the pages read, each once, web addresses only', () => {
  const got = sourcesOf([
    { type: 'text', text: 'a', citations: [{ type: 'web_search_result_location', url: 'https://a.example/x', title: 'A' }, { type: 'char_location' }] },
    { type: 'web_fetch_tool_result', content: { type: 'web_fetch_result', url: 'https://b.example/y', content: { title: null } } },
    { type: 'text', text: 'b', citations: [{ type: 'web_search_result_location', url: 'https://a.example/x', title: 'A again' }, { type: 'web_search_result_location', url: 'javascript:alert(1)', title: 'no' }] },
    { type: 'web_fetch_tool_result', content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_allowed' } },
  ]);
  assert.deepEqual(got, [{ url: 'https://a.example/x', title: 'A' }, { url: 'https://b.example/y', title: 'https://b.example/y' }]);
});

test('the mock only touches the web when the call allows it', async () => {
  const mock = createMockProvider();
  const ask = (web: boolean) => mock.stream({ model: 'm', effort: 'low', system: '', messages: [{ role: 'user', content: 'read https://example.org/page' }], onText: () => {}, ...(web ? { web: { maxUses: 3 } } : {}) });
  assert.equal((await ask(false)).web, undefined);
  const used = await ask(true);
  assert.equal(used.web?.searches, 1);
  assert.deepEqual(used.web?.fetched, ['https://example.org/page']);
});

test('in a reply without the web she still knows whether the web is set up', () => {
  const on = webIdleBlock({ enabled: true, scheduled: false });
  assert.match(on, /they have turned web access on/);
  assert.match(on, /the answer is yes/);
  assert.match(webIdleBlock({ enabled: false, scheduled: false }), /Me → Connections/);
  // A brief or review is about their own things; nothing is said.
  assert.equal(webIdleBlock({ enabled: true, scheduled: true }), '');
});

test('the marker for "this needed the web" is read and never shown', () => {
  assert.match(webIdleBlock({ enabled: true, scheduled: false }), /<<web>>/);
  assert.deepEqual(readWebAsk(`I did not search this time.\n${WEB_ASK}`), { text: 'I did not search this time.', asked: true });
  assert.deepEqual(readWebAsk('Paris.'), { text: 'Paris.', asked: false });
  // As it streams: the marker can arrive split across chunks, and text that only looks like its start still gets through.
  let shown = '';
  const pass = withoutWebAsk((t) => (shown += t));
  for (const chunk of ['a < b and ', 'x <', '< y. I did not search.\n<', '<we', 'b>>']) pass(chunk);
  assert.equal(shown, 'a < b and x << y. I did not search.\n');
});
