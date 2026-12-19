import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { createGeminiProvider, toGeminiContents } from './gemini.ts';
import { createOpenAiProvider, toOpenAiInput } from './openai.ts';
import { createOllamaProvider, listOllamaModels, toOllamaMessages } from './ollama.ts';
import { chatModels, DEFAULT_MODELS, readerFor, settle, vendorOf } from './policy.ts';
import { ProviderError } from './provider.ts';
import { createVendors } from './vendors.ts';
import { createMockProvider } from './mock.ts';

const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200 });
/** A fetch that answers each call with the next canned response and keeps what was sent. */
const fake = (answers: (() => Response)[]) => {
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return answers[sent.length - 1]!();
  }) as unknown as typeof fetch;
  return { sent, fetchFn };
};

test('a model belongs to a vendor by its name, and only vendors with a key are offered', () => {
  assert.equal(vendorOf('claude-opus-5-5'), 'anthropic');
  assert.equal(vendorOf('gpt-6.2-sol'), 'openai');
  assert.equal(vendorOf('gemini-helium'), 'google');
  assert.equal(vendorOf('my-own-model'), null);
  assert.ok(chatModels(['anthropic']).every((m) => m.startsWith('claude-')));
  assert.ok(chatModels(['anthropic', 'openai']).includes('gpt-6.2-sol'));
  assert.ok(!chatModels(['anthropic', 'openai', 'google']).some((m) => /embedding/.test(m)));
});

test('private things and web reading stay with Claude unless a model was named for private things', () => {
  const gpt = { model: 'gpt-6.2-sol', effort: 'medium' as const };
  const inUse = { models: { ...DEFAULT_MODELS, general: gpt }, routes: {} };
  assert.equal(settle(inUse, DEFAULT_MODELS, 'other', 'general').model, 'gpt-6.2-sol');
  assert.equal(settle(inUse, DEFAULT_MODELS, 'code', 'general').model, 'gpt-6.2-sol');
  assert.equal(settle(inUse, DEFAULT_MODELS, 'private', 'general').model, 'claude-sonnet-5-5');
  assert.equal(settle(inUse, DEFAULT_MODELS, 'other', 'general', { web: true }).model, 'claude-sonnet-5-5');
  // Named for private things at that class: the owner's explicit choice is kept, but the web still is not.
  const named = { models: inUse.models, routes: { private: { general: gpt } } };
  assert.equal(settle(named, DEFAULT_MODELS, 'private', 'general').model, 'gpt-6.2-sol');
  assert.equal(settle(named, DEFAULT_MODELS, 'private', 'deep').model, 'claude-fable-5-2');
  assert.equal(settle(named, DEFAULT_MODELS, 'private', 'general', { web: true }).model, 'claude-sonnet-5-5');
  // A server whose own setting is another vendor's model falls back to the built-in Claude model.
  assert.equal(settle(inUse, { ...DEFAULT_MODELS, general: gpt }, 'private', 'general').model, 'claude-sonnet-5-5');
});

test('each call goes to the vendor of its model, and a vendor with no key says so plainly', async () => {
  const mock = createMockProvider();
  const both = createVendors({ anthropic: { ...mock, name: 'anthropic' }, openai: { ...mock, name: 'openai' } })!;
  const ask = (model: string) => both.stream({ model, effort: 'low', system: '', messages: [{ role: 'user', content: 'hello' }], onText: () => {} });
  assert.equal((await ask('gpt-6.2-sol')).provider, 'openai');
  assert.equal((await ask('claude-sonnet-5-5')).provider, 'anthropic');
  assert.equal((await ask('my-own-model')).provider, 'anthropic');
  await assert.rejects(ask('gemini-helium'), (err: Error) => err instanceof ProviderError && /no Google key/.test(err.message));
  assert.equal(createVendors({}), null);
});

test('OpenAI: text streams, a tool call is run and handed back with everything she produced', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque' };
  const call = { type: 'function_call', call_id: 'call_1', name: 'save_task', arguments: '{"title":"Milk"}' };
  const { sent, fetchFn } = fake([
    () => sse([{ type: 'response.output_text.delta', delta: 'One moment.' }, { type: 'response.completed', response: { model: 'gpt-6.2-sol', status: 'completed', output: [reasoning, call], usage: { input_tokens: 10, output_tokens: 5 } } }]),
    () => sse([{ type: 'response.output_text.delta', delta: 'Saved.' }, { type: 'response.completed', response: { model: 'gpt-6.2-sol', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Saved.' }] }], usage: { input_tokens: 20, output_tokens: 3 } } }]),
  ]);
  const ran: unknown[] = [];
  let heard = '';
  const out = await createOpenAiProvider({ apiKey: 'test-key', fetchFn }).stream({
    model: 'gpt-6.2-sol',
    effort: 'max',
    system: 'Be brief.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }] }],
    onText: (d) => (heard += d),
    tools: [{ name: 'save_task', description: 'Saves a task', inputSchema: { properties: { title: { type: 'string' } } } }],
    onTool: async (c) => (ran.push(c), { text: 'done' }),
  });
  assert.equal(out.text, 'One moment.\n\nSaved.');
  assert.equal(heard, out.text);
  assert.deepEqual(out.usage, { inputTokens: 30, outputTokens: 8 });
  assert.deepEqual(ran, [{ name: 'save_task', input: { title: 'Milk' } }]);
  assert.equal(sent[0]!.url, 'https://api.openai.com/v1/responses');
  assert.equal(sent[0]!.headers.authorization, 'Bearer test-key');
  assert.equal(sent[0]!.body.store, false);
  assert.equal(sent[0]!.body.instructions, 'Be brief.');
  assert.deepEqual(sent[0]!.body.reasoning, { effort: 'xhigh' });
  assert.deepEqual(sent[0]!.body.input[0].content[1], { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' });
  assert.equal(sent[0]!.body.tools[0].type, 'function');
  assert.deepEqual(sent[1]!.body.input.slice(1), [reasoning, call, { type: 'function_call_output', call_id: 'call_1', output: 'done' }]);
});

test('OpenAI: a refusal, a cut-off answer, a bad key and a typed answer are each read correctly', async () => {
  const refusal = fake([() => sse([{ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] } }])]);
  const out = await createOpenAiProvider({ apiKey: 'k', fetchFn: refusal.fetchFn }).stream({ model: 'gpt-6-luna', effort: 'low', system: '', messages: [{ role: 'user', content: 'x' }], onText: () => {} });
  assert.equal(out.refused, true);
  assert.equal(out.truncated, true);
  const bad = fake([() => new Response('{"error":{"message":"secret detail"}}', { status: 401 })]);
  await assert.rejects(createOpenAiProvider({ apiKey: 'k', fetchFn: bad.fetchFn }).stream({ model: 'gpt-6-luna', effort: 'low', system: '', messages: [], onText: () => {} }), (err: Error) => err instanceof ProviderError && /OPENAI_API_KEY/.test(err.message) && !/secret/.test(err.message));
  const typed = fake([() => Response.json({ model: 'gpt-6-luna', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"kind":"code"}' }] }], usage: { input_tokens: 7, output_tokens: 2 } }), () => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"kind":7}' }] }] })]);
  const provider = createOpenAiProvider({ apiKey: 'k', fetchFn: typed.fetchFn });
  const schema = z.object({ kind: z.string(), note: z.string().optional() });
  const req = { purpose: 'classify' as const, model: 'gpt-6-luna', effort: 'low' as const, system: 's', prompt: 'p', schema };
  assert.deepEqual(await provider.json(req), { value: { kind: 'code' }, model: 'gpt-6-luna', usage: { inputTokens: 7, outputTokens: 2 } });
  assert.equal(typed.sent[0]!.body.text.format.type, 'json_schema');
  assert.equal((await provider.json(req)).value, null);
  assert.deepEqual(toOpenAiInput([{ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }]), [{ role: 'assistant', content: 'a\n\nb' }]);
});

test('Gemini: text streams without the thinking, and a tool round hands her parts back untouched', async () => {
  const callPart = { functionCall: { id: 'fc_1', name: 'save_task', args: { title: 'Milk' } }, thoughtSignature: 'sig-1' };
  const { sent, fetchFn } = fake([
    () => sse([{ candidates: [{ content: { parts: [{ text: 'pondering', thought: true }, { text: 'One moment.' }] } }] }, { candidates: [{ content: { parts: [callPart] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 6 }, modelVersion: 'gemini-helium' }]),
    () => sse([{ candidates: [{ content: { parts: [{ text: 'Saved.' }, { text: '', thoughtSignature: 'sig-2' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 } }]),
  ]);
  const out = await createGeminiProvider({ apiKey: 'test-key', fetchFn }).stream({
    model: 'gemini-helium',
    effort: 'xhigh',
    system: 'Be brief.',
    messages: [{ role: 'user', content: 'add milk' }],
    onText: () => {},
    tools: [{ name: 'save_task', description: 'Saves a task', inputSchema: { properties: {} } }],
    onTool: async () => ({ text: 'done' }),
  });
  assert.equal(out.text, 'One moment.\n\nSaved.');
  assert.deepEqual(out.usage, { inputTokens: 30, outputTokens: 12 });
  assert.equal(sent[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent?alt=sse');
  assert.ok(!sent[0]!.url.includes('test-key'));
  assert.equal(sent[0]!.headers['x-goog-api-key'], 'test-key');
  assert.equal(sent[0]!.body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.deepEqual(sent[1]!.body.contents.slice(1), [
    { role: 'model', parts: [{ text: 'pondering', thought: true }, { text: 'One moment.' }, callPart] },
    { role: 'user', parts: [{ functionResponse: { id: 'fc_1', name: 'save_task', response: { result: 'done' } } }] },
  ]);
});

test('Gemini: a blocked prompt, a GIF, a failed call and a typed answer are each read correctly', async () => {
  const blocked = fake([() => sse([{ promptFeedback: { blockReason: 'SAFETY' } }])]);
  assert.equal((await createGeminiProvider({ apiKey: 'k', fetchFn: blocked.fetchFn }).stream({ model: 'gemini-helium', effort: 'low', system: '', messages: [{ role: 'user', content: 'x' }], onText: () => {} })).refused, true);
  const turn = toGeminiContents([{ role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'image', mediaType: 'image/gif', data: 'AA', name: 'a.gif' }, { type: 'image', mediaType: 'image/png', data: 'BB' }] }])[0]!;
  assert.match(turn.parts[0]!.text!, /cannot read GIF/);
  assert.deepEqual(turn.parts.slice(1), [{ inlineData: { mimeType: 'image/png', data: 'BB' } }, { text: 'see' }]);
  const down = fake([() => new Response('private words', { status: 503 })]);
  await assert.rejects(createGeminiProvider({ apiKey: 'k', fetchFn: down.fetchFn }).json({ purpose: 'classify', model: 'gemini-helium', effort: 'low', system: '', prompt: '', schema: z.object({}) }), (err: Error) => /503/.test(err.message) && !/private/.test(err.message));
  const typed = fake([() => Response.json({ candidates: [{ content: { parts: [{ text: '{"kind":"writing"}' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, thoughtsTokenCount: 2 } })]);
  const got = await createGeminiProvider({ apiKey: 'k', fetchFn: typed.fetchFn }).json({ purpose: 'classify', model: 'gemini-3.5-flash-lite', effort: 'low', system: 's', prompt: 'p', schema: z.object({ kind: z.string() }) });
  assert.deepEqual(got, { value: { kind: 'writing' }, model: 'gemini-3.5-flash-lite', usage: { inputTokens: 5, outputTokens: 3 } });
  assert.equal(typed.sent[0]!.body.generationConfig.responseMimeType, 'application/json');
});

const nd = (lines: unknown[]) => new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { status: 200 });

test('a local model may be given private things, never the web, and what it answered is read locally', () => {
  const local = { model: 'ollama/qwen3:14b', effort: 'medium' as const };
  assert.equal(vendorOf(local.model), 'local');
  const inUse = { models: { ...DEFAULT_MODELS, general: local }, routes: {} };
  assert.equal(settle(inUse, DEFAULT_MODELS, 'private', 'general').model, local.model);
  assert.equal(settle(inUse, DEFAULT_MODELS, 'other', 'general', { web: true }).model, 'claude-sonnet-5-5');
  // Learning from the reply: the model that answered, or the one named for private things at quick.
  assert.equal(readerFor(inUse, DEFAULT_MODELS, 'private', local.model).model, local.model);
  assert.equal(readerFor({ ...inUse, routes: { private: { quick: { model: 'ollama/small', effort: 'low' } } } }, DEFAULT_MODELS, 'private', local.model).model, 'ollama/small');
  assert.equal(readerFor(inUse, DEFAULT_MODELS, 'other', 'claude-sonnet-5-5').model, 'claude-haiku-5-5');
  const gptQuick = { models: { ...DEFAULT_MODELS, quick: { model: 'gpt-6-luna', effort: 'low' as const } }, routes: {} };
  assert.equal(readerFor(gptQuick, DEFAULT_MODELS, 'private', 'claude-sonnet-5-5').model, 'claude-haiku-5-5');
  assert.equal(readerFor(gptQuick, DEFAULT_MODELS, 'other', 'gpt-6.2-sol').model, 'gpt-6-luna');
  assert.equal(readerFor(gptQuick, DEFAULT_MODELS, 'other', local.model).model, local.model);
});

test('Ollama: text streams without the thinking, a tool round replays her turn, and the name loses its prefix on the wire', async () => {
  const call = { id: 'c1', function: { name: 'save_task', arguments: { title: 'Milk' } } };
  const { sent, fetchFn } = fake([
    () => nd([{ message: { role: 'assistant', content: '', thinking: 'hm' } }, { message: { role: 'assistant', content: 'One moment.' } }, { message: { role: 'assistant', content: '', tool_calls: [call] } }, { done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }]),
    () => nd([{ message: { role: 'assistant', content: 'Saved.' } }, { done: true, done_reason: 'length', prompt_eval_count: 20, eval_count: 2 }]),
  ]);
  const ran: unknown[] = [];
  const out = await createOllamaProvider({ baseUrl: 'http://box:11434/', context: 8000, fetchFn }).stream({
    model: 'ollama/qwen3:14b',
    effort: 'high',
    system: 'Be brief.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }] }],
    onText: () => {},
    tools: [{ name: 'save_task', description: 'Saves a task', inputSchema: { properties: {} } }],
    onTool: async (c) => (ran.push(c), { text: 'done' }),
  });
  assert.equal(out.text, 'One moment.\n\nSaved.');
  assert.equal(out.model, 'ollama/qwen3:14b');
  assert.equal(out.truncated, true);
  assert.deepEqual(out.usage, { inputTokens: 30, outputTokens: 7 });
  assert.deepEqual(ran, [{ name: 'save_task', input: { title: 'Milk' } }]);
  assert.equal(sent[0]!.url, 'http://box:11434/api/chat');
  assert.equal(sent[0]!.body.model, 'qwen3:14b');
  assert.deepEqual(sent[0]!.body.options, { num_ctx: 8000 });
  assert.deepEqual(sent[0]!.body.messages, [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'look', images: ['AAAA'] }]);
  assert.deepEqual(sent[1]!.body.messages.slice(2), [{ role: 'assistant', content: 'One moment.', thinking: 'hm', tool_calls: [call] }, { role: 'tool', tool_name: 'save_task', tool_call_id: 'c1', content: 'done' }]);
});

test('Ollama: a model without tools still answers, a missing model and a cut stream say what to do, and the list is read', async () => {
  const noTools = fake([() => new Response('{"error":"registry.ollama.ai/library/tiny does not support tools"}', { status: 400 }), () => nd([{ message: { role: 'assistant', content: 'Hi.' } }, { done: true, done_reason: 'stop' }])]);
  const ask = (fetchFn: typeof fetch) => createOllamaProvider({ baseUrl: 'http://box:11434', fetchFn }).stream({ model: 'ollama/tiny', effort: 'low', system: '', messages: [{ role: 'user', content: 'hi' }], onText: () => {}, tools: [{ name: 't', description: 'd', inputSchema: {} }], onTool: async () => ({ text: '' }) });
  assert.equal((await ask(noTools.fetchFn)).text, 'Hi.');
  assert.equal(noTools.sent[1]!.body.tools, undefined);
  await assert.rejects(ask(fake([() => new Response('{"error":"model not found"}', { status: 404 })]).fetchFn), /ollama pull tiny/);
  await assert.rejects(ask(fake([() => nd([{ message: { role: 'assistant', content: 'Half' } }])]).fetchFn), /before the answer was finished/);
  await assert.rejects(ask(fake([() => nd([{ error: 'out of memory at /home/someone' }])]).fetchFn), (err: Error) => !/someone/.test(err.message));
  const typed = fake([() => Response.json({ message: { role: 'assistant', content: '{"kind":"code"}' }, prompt_eval_count: 4, eval_count: 3 })]);
  const got = await createOllamaProvider({ baseUrl: 'http://box:11434', fetchFn: typed.fetchFn }).json({ purpose: 'classify', model: 'ollama/tiny', effort: 'low', system: 's', prompt: 'p', schema: z.object({ kind: z.string() }) });
  assert.deepEqual(got, { value: { kind: 'code' }, model: 'ollama/tiny', usage: { inputTokens: 4, outputTokens: 3 } });
  assert.equal(typed.sent[0]!.body.format.type, 'object');
  const tags = (async () => Response.json({ models: [{ name: 'qwen3:14b' }, { name: 'nomic-embed-text:latest' }, { name: 7 }] })) as unknown as typeof fetch;
  assert.deepEqual(await listOllamaModels('http://box:11434', tags), ['ollama/qwen3:14b']);
  assert.deepEqual(await listOllamaModels('http://box:11434', (async () => { throw new Error('down'); }) as unknown as typeof fetch), []);
  assert.deepEqual(toOllamaMessages('', [{ role: 'assistant', content: 'x' }]), [{ role: 'assistant', content: 'x' }]);
});
