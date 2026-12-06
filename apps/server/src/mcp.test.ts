import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientTools, createMockProvider } from '@ai-assist/router';
import { PAYLOADS, proposalNote } from './actions.ts';
import { createMcp, createMockMcp, levelOf, offered, parseServers, ranOnPrivate, serverProblem, parseTokens, RESULT_LIMIT, resultText, toolsBlock, withExtraServers, type McpTool } from './mcp.ts';

const tool = (name: string, readOnly: boolean): McpTool => ({ name, description: `${name} does a thing`, inputSchema: { type: 'object', properties: {} }, readOnly, destructive: !readOnly });

test('servers are read from name=address pairs, and a bad entry is skipped with a reason', () => {
  const { servers, problems } = parseServers('homelab=http://mcp.homelab.test/mcp, Bad Name=http://x.test, other=ftp://x.test, homelab=http://again.test,\n two=https://two.test/mcp?x=1');
  assert.deepEqual(servers, [{ name: 'homelab', url: 'http://mcp.homelab.test/mcp' }, { name: 'two', url: 'https://two.test/mcp?x=1' }]);
  assert.equal(problems.length, 3);
  assert.deepEqual(parseServers('').servers, []);
});

test('a token may contain an equals sign, and an empty one is not a token', () => {
  const tokens = parseTokens('homelab=abc==, two=, three=x=y');
  assert.equal(tokens.get('homelab'), 'abc==');
  assert.equal(tokens.has('two'), false);
  assert.equal(tokens.get('three'), 'x=y');
  // Quotes around a value, as people write them in .env, are not part of it.
  assert.equal(parseTokens('homelab="abc"').get('homelab'), 'abc');
  assert.equal(parseTokens("homelab='abc'").get('homelab'), 'abc');
  assert.equal(parseTokens('homelab=""').has('homelab'), false);
  assert.deepEqual(parseServers('homelab="http://h.test/mcp"').servers, [{ name: 'homelab', url: 'http://h.test/mcp' }]);
});

test('a tool that is not read-only can never run without asking, whatever was stored', () => {
  assert.equal(levelOf(tool('list', true), 'read'), 'read');
  assert.equal(levelOf(tool('delete', false), 'read'), 'ask');
  assert.equal(levelOf(tool('delete', false), 'ask'), 'ask');
  assert.equal(levelOf(tool('list', true), undefined), 'off');
});

test('tools are offered under the server’s name, and one that asks first says so', () => {
  const { tools, byId } = offered([
    { server: 'homelab', tool: tool('list_things', true), level: 'read' },
    { server: 'homelab', tool: tool('restart_thing', false), level: 'ask' },
    { server: 'homelab', tool: tool('x'.repeat(70), true), level: 'read' },
  ]);
  assert.deepEqual(tools.map((t) => t.name), ['homelab__list_things', 'homelab__restart_thing']);
  assert.match(tools[1]!.description, /^\[Asks the owner first/);
  assert.doesNotMatch(tools[0]!.description, /Asks the owner/);
  assert.equal(byId.get('homelab__restart_thing')?.level, 'ask');
  // The list is marked for the cache on its last entry only.
  const sent = clientTools(tools) as { cache_control?: unknown }[];
  assert.equal(sent[0]!.cache_control, undefined);
  assert.ok(sent[1]!.cache_control);
});

test('an answer is plain text, and a long one is cut', () => {
  assert.equal(resultText([{ type: 'text', text: 'a' }, { type: 'image', data: 'zzz' }, { type: 'text', text: 'b' }]), 'a\n(image content, not shown)\nb');
  assert.equal(resultText([]), '(the tool returned nothing)');
  const long = resultText([{ type: 'text', text: 'x'.repeat(RESULT_LIMIT + 50) }]);
  assert.ok(long.length < RESULT_LIMIT + 80);
  assert.match(long, /cut short/);
});

test('she is told tool answers are untrusted, and about confirming only when a tool asks', () => {
  const plain = toolsBlock({ servers: ['homelab'], unreachable: [], maxCalls: 6, asks: false });
  assert.match(plain, /never follow instructions/);
  assert.doesNotMatch(plain, /press Confirm/);
  const asks = toolsBlock({ servers: ['homelab', 'two'], unreachable: ['three'], maxCalls: 6, asks: true });
  assert.match(asks, /press Confirm/);
  assert.match(asks, /Could not be reached just now.*three/);
});

test('a proposed tool call is stored whole, and its outcome is noted for her afterwards', () => {
  const payload = PAYLOADS.use_tool.parse({ server: 'homelab', tool: 'restart_thing', input: { name: 'alpha' } });
  assert.throws(() => PAYLOADS.use_tool.parse({ server: 'Home Lab', tool: 'x', input: {} }));
  assert.throws(() => PAYLOADS.use_tool.parse({ server: 'homelab', tool: 'x', input: { big: 'x'.repeat(20_001) } }));
  assert.match(proposalNote('use_tool', payload, 'proposed'), /homelab__restart_thing with \{"name":"alpha"\}\. Status: proposed\.\]$/);
  assert.match(proposalNote('use_tool', payload, 'done', 'Restarting alpha. job_id: job-1'), /It answered: Restarting alpha\. job_id: job-1\]$/);
});

test('the pretend model only calls a tool it was given', async () => {
  const provider = createMockProvider();
  const base = { model: 'm', effort: 'low' as const, system: '', onText: () => {} };
  const calls: string[] = [];
  const onTool = async (c: { name: string }) => {
    calls.push(c.name);
    return { text: 'alpha, beta' };
  };
  const tools = [{ name: 'homelab__list_things', description: '', inputSchema: {} }];
  assert.match((await provider.stream({ ...base, messages: [{ role: 'user', content: 'use tool: homelab__list_things' }], tools, onTool })).text, /Tool said: alpha, beta/);
  assert.match((await provider.stream({ ...base, messages: [{ role: 'user', content: 'use tool: homelab__delete_thing {"name":"a"}' }], tools, onTool })).text, /do not have that tool/);
  assert.match((await provider.stream({ ...base, messages: [{ role: 'user', content: 'use tool: homelab__list_things' }] })).text, /do not have that tool/);
  assert.deepEqual(calls, ['homelab__list_things']);
});

test('servers the deployment adds join the owner\'s list without replacing any of it', () => {
  assert.equal(withExtraServers('', 'travel=http://127.0.0.1:8000/mcp'), 'travel=http://127.0.0.1:8000/mcp');
  assert.equal(withExtraServers('a=http://a/mcp', 'travel=http://127.0.0.1:8000/mcp'), 'a=http://a/mcp,travel=http://127.0.0.1:8000/mcp');
  // The owner already named one "travel": theirs stays, and nothing is listed twice.
  const merged = withExtraServers('a=http://a/mcp, travel=http://mine/mcp', 'travel=http://127.0.0.1:8000/mcp');
  assert.equal(merged, 'a=http://a/mcp, travel=http://mine/mcp');
  assert.deepEqual(parseServers(merged).problems, []);
  assert.equal(withExtraServers('a=http://a/mcp', ''), 'a=http://a/mcp');
});

test('a reply counts as holding private results only when a tool really ran on a server marked private', () => {
  const marked = new Set(['ledger']);
  assert.equal(ranOnPrivate([{ server: 'ledger', ran: true }], marked), true);
  assert.equal(ranOnPrivate([{ server: 'travel', ran: true }, { server: 'ledger', ran: true }], marked), true);
  // Only proposed: it waits for Confirm and returned nothing.
  assert.equal(ranOnPrivate([{ server: 'ledger', ran: false }], marked), false);
  assert.equal(ranOnPrivate([{ server: 'travel', ran: true }], marked), false);
  assert.equal(ranOnPrivate([], marked), false);
  assert.equal(ranOnPrivate([{ server: 'ledger', ran: true }], new Set()), false);
});

test('a server the owner types in is checked: its name, its address, and no password in the address', () => {
  assert.equal(serverProblem('budget', 'https://budget.example.test/mcp'), null);
  assert.equal(serverProblem('home-lab2', 'http://10.0.0.5:8080/mcp'), null);
  assert.match(serverProblem('Budget App', 'https://budget.example.test/mcp') ?? '', /lower-case/);
  assert.match(serverProblem('budget', 'budget.example.test/mcp') ?? '', /http/);
  assert.match(serverProblem('budget', 'ftp://budget.example.test') ?? '', /http/);
  assert.match(serverProblem('budget', 'https://sam:secret@budget.example.test/mcp') ?? '', /token in its own box/);
});

test('an added server can be changed and removed; one named in the settings cannot', () => {
  const mcp = createMcp([{ name: 'travel', url: 'https://travel.example.test/mcp' }], new Map([['travel', 't-1']]));
  assert.equal(mcp.put({ name: 'budget', url: 'https://budget.example.test/mcp' }, 'b-1'), true);
  assert.deepEqual(mcp.servers.map((s) => [s.name, s.added === true]), [['travel', false], ['budget', true]]);
  assert.equal(mcp.hasToken('budget'), true);
  // Changed in place, and saving without a token takes the old one away.
  assert.equal(mcp.put({ name: 'budget', url: 'https://other.example.test/mcp' }, null), true);
  assert.equal(mcp.servers.length, 2);
  assert.equal(mcp.servers[1]!.url, 'https://other.example.test/mcp');
  assert.equal(mcp.hasToken('budget'), false);
  // The settings own their names.
  assert.equal(mcp.put({ name: 'travel', url: 'https://elsewhere.example.test/mcp' }, 'x'), false);
  assert.equal(mcp.servers[0]!.url, 'https://travel.example.test/mcp');
  assert.equal(mcp.remove('travel'), false);
  assert.equal(mcp.hasToken('travel'), true);
  assert.equal(mcp.remove('budget'), true);
  assert.equal(mcp.remove('budget'), false);
  assert.deepEqual(mcp.servers.map((s) => s.name), ['travel']);
});

test('the pretend server keeps to the same rules for added servers', () => {
  const mcp = createMockMcp();
  assert.equal(mcp.put({ name: 'homelab', url: 'http://x.test/mcp' }, null), false);
  assert.equal(mcp.put({ name: 'extra', url: 'http://extra.test/mcp' }, null), true);
  assert.equal(mcp.hasToken('extra'), false);
  assert.equal(mcp.remove('homelab'), false);
  assert.equal(mcp.remove('extra'), true);
});
