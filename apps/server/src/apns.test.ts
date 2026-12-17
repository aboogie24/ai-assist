import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { apnsConfig, apnsPayload, apnsProblem, apnsToken, collapseId, createMockApns, isDeviceToken, readApnsKey } from './apns.ts';

const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const base = { apnsKey: '', apnsKeyId: '', apnsTeamId: '', apnsTopic: 'dev.example.app' };

test('push to phones is off with no settings and refuses half a set', () => {
  assert.equal(apnsConfig(base), null);
  assert.throws(() => apnsConfig({ ...base, apnsKeyId: 'ABCDEFGHIJ' }), /together/);
  assert.throws(() => apnsConfig({ ...base, apnsKey: 'not a key', apnsKeyId: 'ABCDEFGHIJ', apnsTeamId: 'TEAM123456' }), /APNS_KEY is not a key/);
});

test('the key is read as text, with escaped line breaks, or as base64', () => {
  for (const raw of [pem, pem.replace(/\n/g, '\\n'), Buffer.from(pem).toString('base64')]) assert.equal(readApnsKey(raw).asymmetricKeyType, 'ec');
  const config = apnsConfig({ ...base, apnsKey: Buffer.from(pem).toString('base64'), apnsKeyId: ' ABCDEFGHIJ ', apnsTeamId: 'TEAM123456' });
  assert.equal(config?.keyId, 'ABCDEFGHIJ');
  assert.equal(config?.topic, 'dev.example.app');
});

test('a key of the wrong kind is refused', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  assert.throws(() => apnsConfig({ ...base, apnsKey: rsa, apnsKeyId: 'ABCDEFGHIJ', apnsTeamId: 'TEAM123456' }), /not the kind of key/);
});

test('the pass names the key and team and carries a signature Apple can check', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const [head, claims, signature] = apnsToken({ key: pair.privateKey, keyId: 'ABCDEFGHIJ', teamId: 'TEAM123456' }, now).split('.') as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'ABCDEFGHIJ' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), { iss: 'TEAM123456', iat: now.getTime() / 1000 });
  const raw = Buffer.from(signature, 'base64url');
  assert.equal(raw.length, 64);
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey(pair.privateKey), dsaEncoding: 'ieee-p1363' }, raw));
});

test('only the title is sent, as one short line, with what to open when tapped', () => {
  assert.deepEqual(JSON.parse(apnsPayload({ title: '  Morning\nbrief ', tag: 'brief:2026-12-10', messageId: 'm1' })), { aps: { alert: { title: 'Morning brief' } }, body: { messageId: 'm1' } });
  assert.deepEqual(JSON.parse(apnsPayload({ title: 'Call the dentist', tag: 'task:1' })), { aps: { alert: { title: 'Call the dentist' } } });
});

test('a collapse id fits in the 64 bytes Apple allows and stays valid text', () => {
  assert.equal(collapseId('task:abc:2026-12-10T09:00'), 'task:abc:2026-12-10T09:00');
  assert.ok(Buffer.byteLength(collapseId('x'.repeat(200))) === 64);
  const cut = collapseId(`${'x'.repeat(63)}é`);
  assert.ok(Buffer.byteLength(cut) <= 64 && !cut.includes('�'));
});

test('a device token is lower-case hex of the length Apple uses', () => {
  assert.ok(isDeviceToken('ab'.repeat(32)));
  for (const no of ['', 'AB'.repeat(32), 'ab'.repeat(31), 'zz'.repeat(32), `${'ab'.repeat(32)}/../x`]) assert.ok(!isDeviceToken(no), no);
});

test('the stand-in sender records what it was asked to send and reports a device that is gone', async () => {
  const apns = createMockApns(() => {});
  assert.deepEqual(await apns.send({ token: 'ab'.repeat(32), sandbox: false }, { title: 'Hello', tag: 't' }), { ok: true, gone: false, status: 200 });
  assert.equal((await apns.send({ token: `dead${'ab'.repeat(30)}`, sandbox: true }, { title: 'Hello', tag: 't' })).gone, true);
  assert.deepEqual(apns.sent.map((s) => s.title), ['Hello', 'Hello']);
});

test('a refusal from Apple is put in words the owner can act on', () => {
  assert.match(apnsProblem(0), /could not reach Apple/);
  assert.match(apnsProblem(410, 'Unregistered'), /Open the app/);
  assert.match(apnsProblem(400, 'BadDeviceToken'), /Open the app/);
  assert.match(apnsProblem(400, 'DeviceTokenNotForTopic'), /APNS_TOPIC/);
  assert.match(apnsProblem(403, 'BadEnvironmentKeyInToken'), /Production/);
  assert.match(apnsProblem(403, 'InvalidProviderToken'), /APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID/);
  assert.match(apnsProblem(503), /Try again/);
  assert.equal(apnsProblem(400, 'PayloadEmpty'), 'Apple refused it (PayloadEmpty).');
});
