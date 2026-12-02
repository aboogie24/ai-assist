import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toMessageParams } from './anthropic.ts';
import { createMockProvider } from './mock.ts';
import { estimateImageTokens, turnImages, turnText, type ChatTurn } from './provider.ts';

// A real 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const withImage: ChatTurn = {
  role: 'user',
  content: [
    { type: 'image', mediaType: 'image/png', data: PNG, name: 'screenshot.png', width: 1, height: 1 },
    { type: 'text', text: 'What is in this?' },
  ],
};

test('a turn with an image becomes an image block and a text block for the API', () => {
  const out = toMessageParams([{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }, withImage]);
  assert.equal(out[0]!.content, 'hello');
  assert.equal(out[1]!.content, 'hi');
  assert.deepEqual(out[2], {
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      { type: 'text', text: 'What is in this?' },
    ],
  });
});

test('turnText and turnImages read either shape of turn', () => {
  assert.equal(turnText({ role: 'user', content: 'plain' }), 'plain');
  assert.equal(turnText(withImage), 'What is in this?');
  assert.equal(turnImages(withImage).length, 1);
  assert.equal(turnImages({ role: 'user', content: 'plain' }).length, 0);
});

test('image token estimates follow the published table', () => {
  assert.equal(estimateImageTokens(200, 200), 64);
  assert.equal(estimateImageTokens(1000, 1000), 1296);
  assert.equal(estimateImageTokens(1920, 1080), 2691);
  assert.equal(estimateImageTokens(3840, 2160), 4784);
  assert.equal(estimateImageTokens(), 4784);
});

test('the mock says what images it received and counts them in its usage', async () => {
  const mock = createMockProvider();
  const base = { model: 'mock-model', effort: 'low' as const, system: '', onText: () => {} };
  const plain = await mock.stream({ ...base, messages: [{ role: 'user', content: 'What is in this?' }] });
  const seen = await mock.stream({ ...base, messages: [withImage] });
  assert.match(seen.text, /You said: "What is in this\?"/);
  assert.match(seen.text, /I received 1 image with this message: screenshot\.png \(image\/png, 1x1, 69 bytes\)/);
  assert.ok(!/image/.test(plain.text));
  assert.ok(seen.usage.inputTokens > plain.usage.inputTokens);

  const later = await mock.stream({ ...base, messages: [withImage, { role: 'assistant', content: 'A dot.' }, { role: 'user', content: 'And now?' }] });
  assert.match(later.text, /1 earlier image is still in view/);
});
