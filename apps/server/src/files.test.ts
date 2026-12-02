import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanName, extractText, fileBlock, imageBudget, MAX_IMAGE_BYTES, MAX_PROMPT_IMAGES, pickImages, picturesBlock, sniffImage, type FileRow } from './files.ts';

const row = (name: string, text: string | null): FileRow => ({ id: name, userId: 'u', name, mime: 'text/plain', size: 1, text, learnedAt: null, createdAt: new Date() });

test('cleanName drops path parts and control characters', () => {
  assert.equal(cleanName('../../etc/passwd'), 'passwd');
  assert.equal(cleanName('C:\\Users\\me\\notes.txt'), 'notes.txt');
  assert.equal(cleanName('a\u0000b\n.txt'), 'ab.txt');
  assert.equal(cleanName('   '), 'untitled');
});

test('extractText reads text files and runs the filter layer', async () => {
  const text = await extractText(Buffer.from('Standup is at 9.\npassword: hunter2hunter2'), 'notes.md', 'text/markdown');
  assert.ok(text?.includes('Standup is at 9.'));
  assert.ok(!text?.includes('hunter2hunter2'));
});

test('extractText leaves unreadable types alone', async () => {
  assert.equal(await extractText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), 'photo.png', 'image/png'), null);
  assert.equal(await extractText(Buffer.from([1, 0, 2, 0]), 'odd.txt', 'text/plain'), null);
});

test('fileBlock stays inside its budget and says what it left out', () => {
  const { block, used } = fileBlock([row('a.txt', 'x'.repeat(500)), row('b.txt', 'y'.repeat(500)), row('c.png', null)], 600);
  assert.ok(used <= 600 + '\n[Cut here to fit.]'.length);
  assert.ok(block.includes('<file name="a.txt">'));
  assert.ok(block.includes('too much file text'));
  assert.ok(block.includes('cannot be read yet'));
});

// ----- images -----
// Invented fixtures: a real 1x1 PNG, and just enough header for the other kinds to be measured.
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const pngHeader = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const gif = (w: number, h: number) => {
  const b = Buffer.alloc(16);
  b.write('GIF89a', 0, 'latin1');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
};
const jpeg = (w: number, h: number) => {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.from([0xff, 0xc2, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(8)]);
};
const webp = (w: number, h: number) => {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1');
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
};
const image = (name: string, bytes: Buffer, mime = 'image/png'): FileRow => ({ id: name, userId: 'u', name, mime, size: bytes.length, text: null, learnedAt: null, createdAt: new Date() });
const reader = (files: Record<string, Buffer>) => async (id: string) => {
  const buf = files[id];
  if (!buf) throw new Error('missing');
  return buf;
};

test('sniffImage tells the four kinds apart by their bytes and measures them', () => {
  assert.deepEqual(sniffImage(PNG_1X1), { mediaType: 'image/png', width: 1, height: 1 });
  assert.deepEqual(sniffImage(gif(320, 200)), { mediaType: 'image/gif', width: 320, height: 200 });
  assert.deepEqual(sniffImage(jpeg(1024, 768)), { mediaType: 'image/jpeg', width: 1024, height: 768 });
  assert.deepEqual(sniffImage(webp(640, 480)), { mediaType: 'image/webp', width: 640, height: 480 });
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff])), null);
});

test('pickImages sends an image as a picture and says so in its note', async () => {
  const shot = image('screenshot.png', PNG_1X1);
  const budget = imageBudget();
  const { images, notes } = await pickImages([shot, row('notes.txt', 'plain text')], budget, reader({ 'screenshot.png': PNG_1X1 }));
  assert.equal(images.length, 1);
  assert.deepEqual(images[0], { type: 'image', mediaType: 'image/png', data: PNG_1X1.toString('base64'), name: 'screenshot.png', width: 1, height: 1 });
  assert.match(notes.get('screenshot.png')!, /attached to this message/);
  assert.equal(notes.has('notes.txt'), false);
  assert.equal(budget.count, MAX_PROMPT_IMAGES - 1);
  // The note replaces the old "cannot be read yet" line in the text that goes with the picture.
  const { block } = fileBlock([shot], 1000, notes);
  assert.ok(block.includes('<file name="screenshot.png">(An image, 1x1 px.'));
  assert.ok(!block.includes('cannot be read yet'));
});

test('pickImages trusts the bytes, not the name or the type the browser sent', async () => {
  const mislabelled = image('photo.png', jpeg(800, 600), 'image/png');
  const { images } = await pickImages([mislabelled], imageBudget(), reader({ 'photo.png': jpeg(800, 600) }));
  assert.equal(images[0]?.mediaType, 'image/jpeg');
});

test('pickImages explains what it cannot send', async () => {
  const heic = image('IMG_0001.heic', Buffer.from('not a picture she can see'), 'image/heic');
  const huge = { ...image('poster.png', PNG_1X1), size: MAX_IMAGE_BYTES + 1 };
  const wide = image('panorama.png', pngHeader(9000, 400));
  const gone = image('lost.jpg', PNG_1X1, 'image/jpeg');
  const { images, notes } = await pickImages([heic, huge, wide, gone], imageBudget(), reader({ 'IMG_0001.heic': Buffer.from('not a picture she can see'), 'panorama.png': pngHeader(9000, 400) }));
  assert.equal(images.length, 0);
  assert.match(notes.get('IMG_0001.heic')!, /HEIC.*Only PNG, JPEG, GIF and WebP/);
  assert.match(notes.get('poster.png')!, /too large to look at: 7\.0 MB/);
  assert.match(notes.get('panorama.png')!, /9000x400 px.*8000 px/);
  assert.match(notes.get('lost.jpg')!, /stored copy is missing/);
});

test('pickImages stops at the cap, and what is left out becomes an "earlier" note', async () => {
  const rows = Array.from({ length: MAX_PROMPT_IMAGES + 2 }, (_, i) => image(`shot-${i}.png`, PNG_1X1));
  const files = Object.fromEntries(rows.map((r) => [r.id, PNG_1X1]));
  const budget = imageBudget();
  // Newest message first, as the chat route calls it: the budget carries over to the older message.
  const newest = await pickImages(rows.slice(2), budget, reader(files));
  const older = await pickImages(rows.slice(0, 2), budget, reader(files));
  assert.equal(newest.images.length, MAX_PROMPT_IMAGES);
  assert.equal(older.images.length, 0);
  assert.match(older.notes.get('shot-0.png')!, /attached here earlier/);

  const tight = { count: 5, bytes: PNG_1X1.length };
  const byBytes = await pickImages(rows.slice(0, 2), tight, reader(files));
  assert.equal(byBytes.images.length, 1);
  assert.match(byBytes.notes.get('shot-1.png')!, /attached here earlier/);
});

test('picturesBlock tells her pictures are in front of her, and says nothing when none are', () => {
  assert.equal(picturesBlock(0, 0), '');
  const one = picturesBlock(1, 1);
  assert.match(one, /you can see images in this reply/);
  assert.match(one, /One picture is attached, with their latest message/);
  assert.match(one, /do not repeat it/);
  assert.match(picturesBlock(3, 1), /3 pictures are attached, 1 with their latest message and the rest with earlier ones/);
  assert.match(picturesBlock(2, 0), /with earlier messages in this conversation/);
});
