import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byteRange, createElevenLabs, GrowingAudio, speakable, speakCostUsd, SpeechError, transcribeCostUsd, speechCutter } from './voice.ts';

test('speakable strips markdown, code and links', () => {
  const out = speakable('## Plan\n\n- **Call** [Dana](https://x.test/a) at `noon`\n- See https://example.com/long\n\n```js\nlet a = 1;\n```');
  assert.ok(!/[#*`\[\]]|https?:/.test(out), out);
  assert.match(out, /Call Dana at noon/);
  assert.match(out, /code, on screen/);
});

test('speakable reads a table row by row', () => {
  const out = speakable('Two options:\n\n| Price | Airline | Stops |\n|--:|:--|:-:|\n| **$310** | British Airways | Nonstop |\n| $295 | Delta | |\n\nUse a | b carefully.');
  assert.match(out, /Price: \$310, Airline: British Airways, Stops: Nonstop\./);
  assert.match(out, /Price: \$295, Airline: Delta\./);
  assert.ok(!/--|\*/.test(out), out);
  assert.match(out, /Use a \| b carefully\./);
});

test('speakable cuts long replies at a sentence end', () => {
  const out = speakable('One two three. '.repeat(100), 200);
  assert.ok(out.length < 240);
  assert.match(out, /three\. The rest is on screen\.$/);
});

test('byteRange reads start, end and suffix ranges', () => {
  assert.deepEqual(byteRange('bytes=0-1', 100), { start: 0, end: 1 });
  assert.deepEqual(byteRange('bytes=50-', 100), { start: 50, end: 99 });
  assert.deepEqual(byteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange('bytes=10-500', 100), { start: 10, end: 99 });
  assert.equal(byteRange('bytes=200-', 100), null);
  assert.equal(byteRange(undefined, 100), null);
  assert.equal(byteRange('items=0-1', 100), null);
});

test('costs follow the list prices', () => {
  assert.equal(speakCostUsd('eleven_flash_v2_5', 1000), 0.04);
  assert.equal(speakCostUsd('eleven_v4', 500), 0.04);
  assert.ok(Math.abs(transcribeCostUsd(3600) - 0.2) < 1e-9);
});

test('elevenlabs client sends the documented requests and lists only stock and library voices', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (url.includes('/speech-to-text')) return Response.json({ text: ' hello there ', audio_duration_secs: 2.5 });
    if (url.includes('/text-to-speech/')) return new Response(new Uint8Array([1, 2, 3]));
    if (url.includes('/v2/voices'))
      return Response.json({
        voices: [
          { voice_id: 'a1', name: 'Stock', category: 'premade', labels: { gender: 'female' }, preview_url: 'https://cdn.test/a.mp3' },
          { voice_id: 'b2', name: 'Clone', category: 'cloned' },
          { voice_id: 'c3', name: 'Library', category: 'professional', is_owner: false, sharing: { status: 'copied' } },
          { voice_id: 'd4', name: 'My own clone', category: 'professional', is_owner: true, sharing: { status: 'enabled' } },
          { voice_id: 'e5', name: 'Celebrity', category: 'famous', is_owner: false, sharing: { status: 'copied' } },
        ],
        has_more: false,
      });
    return Response.json({ detail: { message: 'nope' } }, { status: 401 });
  }) as unknown as typeof fetch;
  const el = createElevenLabs({ apiKey: 'k', sttModel: 'scribe_v3', ttsModel: 'eleven_flash_v2_5', fetch: fake });

  assert.deepEqual(await el.transcribe(Buffer.from('x'), 's.webm', 'audio/webm'), { text: 'hello there', seconds: 2.5 });
  assert.equal(seen[0]!.url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal((seen[0]!.init.headers as Record<string, string>)['xi-api-key'], 'k');
  assert.equal((seen[0]!.init.body as FormData).get('model_id'), 'scribe_v3');

  const said = await el.speak('Hi', 'voice1');
  assert.equal((await said.whole()).length, 3);
  assert.equal(seen[1]!.url, 'https://api.elevenlabs.io/v1/text-to-speech/voice1/stream?output_format=mp3_44100_128');
  assert.deepEqual(JSON.parse(seen[1]!.init.body as string), { text: 'Hi', model_id: 'eleven_flash_v2_5' });

  assert.deepEqual((await el.voices()).map((v) => v.id), ['a1', 'c3']);
});

test('elevenlabs errors carry the status and message', async () => {
  const fake = (async () => Response.json({ detail: { message: 'Invalid API key' } }, { status: 401 })) as unknown as typeof fetch;
  const el = createElevenLabs({ apiKey: 'bad', sttModel: 's', ttsModel: 't', fetch: fake });
  await assert.rejects(el.voices(), (err) => err instanceof SpeechError && err.status === 401 && err.message === 'Invalid API key');
});

/** Feeds text a few characters at a time, as a reply arrives. */
function cutAsWritten(text: string, max?: number): string[] {
  const cutter = speechCutter(max);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += 7) out.push(...cutter.push(text.slice(i, i + 7)));
  return [...out, ...cutter.end()];
}

test('speechCutter starts with a short stretch and loses no words', () => {
  const text = 'Good morning, and welcome back. You have three things today, and the first is at nine. The second is a call with the bank about the loan papers, which should be short. After that the afternoon is clear. Want me to block it out?';
  const parts = cutAsWritten(text);
  assert.equal(parts[0], 'Good morning, and welcome back.');
  assert.ok(parts.length >= 2);
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text);
});

test('speechCutter keeps a table, a code block and a numbered list whole', () => {
  const table = cutAsWritten('Here are the two flights I found for you.\n\n| Airline | Price |\n| --- | --- |\n| Kenya Airways | $900 |\n| Emirates | $1,100 |\n\nThe first is cheaper.');
  assert.ok(table.some((p) => p.includes('Airline: Kenya Airways, Price: $900.') && p.includes('Airline: Emirates, Price: $1,100.')));
  assert.ok(!table.join(' ').includes('|'));

  const code = cutAsWritten('Run this one command now.\n\n```\nnpm test. Then wait.\nnpm run build\n```\n\nThat is all there is to it.');
  assert.equal(code.join(' ').match(/code, on screen/g)?.length, 1);
  assert.ok(!code.join(' ').includes('npm'));

  const list = cutAsWritten('Do these in order please.\n\n1. Call the school.\n2. Pay the invoice.\n');
  assert.ok(!list.some((p) => /^\d+\.?$/.test(p.trim())));
  assert.ok(list.join(' ').includes('Call the school.'));
});

test('speechCutter stops at the limit and says the rest is on screen', () => {
  const parts = cutAsWritten('This is one sentence of a long reply. '.repeat(40), 300);
  const all = parts.join(' ');
  assert.ok(all.length <= 330);
  assert.ok(all.endsWith('The rest is on screen.'));
});

test('ElevenLabs is sent a speed only when it is not the normal one', async () => {
  const bodies: any[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const speech = createElevenLabs({ apiKey: 'k', sttModel: 's', ttsModel: 't', fetch });
  await speech.speak('Hello.', 'v1');
  await speech.speak('Hello.', 'v1', 1.15);
  assert.equal(bodies[0].voice_settings, undefined);
  assert.deepEqual(bodies[1].voice_settings, { speed: 1.15 });
});

/** A source that gives a chunk each time `next` is called, so a test decides when audio "arrives". */
function slowSource() {
  const gates: (() => void)[] = [];
  const chunks = ['one', 'two', 'three'];
  async function* source() {
    for (const c of chunks) {
      await new Promise<void>((go) => gates.push(go));
      yield new TextEncoder().encode(c);
    }
  }
  return { source: source(), next: async () => (gates.shift()?.(), await new Promise((r) => setImmediate(r))) };
}

test('growing audio is readable from the first chunk, before the last has arrived', async () => {
  const { source, next } = slowSource();
  const audio = new GrowingAudio('audio/mpeg', source);
  const got: string[] = [];
  const reading = (async () => {
    for await (const chunk of audio.read()) got.push(chunk.toString());
  })();
  await next();
  assert.deepEqual(got, ['one']);
  assert.equal(audio.done, false);
  assert.equal((await audio.head(1)).toString(), 'o');
  await next();
  await next();
  await next();
  await reading;
  assert.deepEqual(got, ['one', 'two', 'three']);
  assert.equal(audio.done, true);
  assert.equal((await audio.whole()).toString(), 'onetwothree');
  // A second reader, after the end, still gets it all from the start.
  const again: string[] = [];
  for await (const chunk of audio.read()) again.push(chunk.toString());
  assert.equal(again.join(''), 'onetwothree');
});

test('growing audio that breaks off tells its readers, and keeps nothing as whole', async () => {
  async function* broken() {
    yield new TextEncoder().encode('start');
    throw new Error('socket closed');
  }
  const audio = new GrowingAudio('audio/mpeg', broken());
  const got: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of audio.read()) got.push(chunk.toString());
  }, SpeechError);
  assert.deepEqual(got, ['start']);
  await assert.rejects(audio.whole(), SpeechError);
  // The first byte did arrive, so a check for "is there audio" still passes.
  assert.equal((await audio.head(1)).toString(), 's');
});

test('audio made in one piece is complete at once', async () => {
  const audio = GrowingAudio.whole(Buffer.from('abc'), 'audio/wav');
  assert.equal(audio.done, true);
  assert.equal((await audio.whole()).toString(), 'abc');
});
