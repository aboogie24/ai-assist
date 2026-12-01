import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byteRange, createElevenLabs, speakable, speakCostUsd, SpeechError, transcribeCostUsd } from './voice.ts';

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
  assert.equal(said.audio.length, 3);
  assert.equal(seen[1]!.url, 'https://api.elevenlabs.io/v1/text-to-speech/voice1/stream?output_format=mp3_44100_128');
  assert.deepEqual(JSON.parse(seen[1]!.init.body as string), { text: 'Hi', model_id: 'eleven_flash_v2_5' });

  assert.deepEqual((await el.voices()).map((v) => v.id), ['a1', 'c3']);
});

test('elevenlabs errors carry the status and message', async () => {
  const fake = (async () => Response.json({ detail: { message: 'Invalid API key' } }, { status: 401 })) as unknown as typeof fetch;
  const el = createElevenLabs({ apiKey: 'bad', sttModel: 's', ttsModel: 't', fetch: fake });
  await assert.rejects(el.voices(), (err) => err instanceof SpeechError && err.status === 401 && err.message === 'Invalid API key');
});
