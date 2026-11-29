import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanName, extractText, fileBlock, type FileRow } from './files.ts';

const row = (name: string, text: string | null): FileRow => ({ id: name, userId: 'u', name, mime: 'text/plain', size: 1, text, createdAt: new Date() });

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
