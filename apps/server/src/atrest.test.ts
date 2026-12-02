import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { blindTerms, isSealed, openText, openTextStrict, sealText, setAtRestKey, UNREADABLE } from './atrest.ts';

const key = (s: string) => createHash('sha256').update(s).digest();

test('sealed text reads back, hides what it says, and is different every time', () => {
  setAtRestKey(key('one'));
  const a = sealText('Dana is moving to Lisbon in March');
  const b = sealText('Dana is moving to Lisbon in March');
  assert.equal(isSealed(a), true);
  assert.ok(!a.includes('Dana') && !a.includes('Lisbon'));
  assert.notEqual(a, b);
  assert.equal(openText(a), 'Dana is moving to Lisbon in March');
  assert.equal(openText(sealText('')), '');
  assert.equal(openText(sealText('naïve café ☕')), 'naïve café ☕');
});

test('text that was never encrypted passes through, and sealing twice does not wrap twice', () => {
  setAtRestKey(key('one'));
  assert.equal(openText('written before encryption existed'), 'written before encryption existed');
  const once = sealText('hello there');
  assert.equal(sealText(once), once);
});

test('a wrong key or an altered value cannot be read, and never yields other text', () => {
  setAtRestKey(key('one'));
  const sealed = sealText('the real memory');
  const parts = sealed.split(':');
  const tampered = [...parts.slice(0, -1), Buffer.from('something else!').toString('base64')].join(':');
  assert.throws(() => openTextStrict(tampered));
  assert.equal(openText(tampered), UNREADABLE);
  setAtRestKey(key('two'));
  assert.throws(() => openTextStrict(sealed));
  assert.equal(openText(sealed), UNREADABLE);
  setAtRestKey(key('one'));
  assert.equal(openText(sealed), 'the real memory');
});

test('blind terms match the same words under the same key, and say nothing readable', () => {
  setAtRestKey(key('one'));
  const item = blindTerms('Offsite plans\nThe meetings are in Lisbon in March');
  const [lisbon] = blindTerms('lisbon');
  const [meeting] = blindTerms('meeting');
  assert.ok(item.includes(lisbon!));
  // The same light stemming as keyword search: "meetings" is found by "meeting".
  assert.ok(item.includes(meeting!));
  assert.ok(!item.includes(blindTerms('budget')[0]!));
  assert.ok(item.every((t) => /^[0-9a-f]{16}$/.test(t)));
  // Small words are not indexed at all.
  assert.deepEqual(blindTerms('the in of'), []);
  setAtRestKey(key('two'));
  assert.notEqual(blindTerms('lisbon')[0], lisbon);
  setAtRestKey(key('one'));
});
