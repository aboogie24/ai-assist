import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { testProblem } from './routes-push.ts';
import { createMockPush, isPushEndpoint, loadVapidKeys, pushTitle } from './push.ts';

test('only browser push relays over https are accepted as endpoints', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc:def', 'https://web.push.apple.com/QGx', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://wns2-by3p.notify.windows.com/w/?token=abc']) assert.ok(isPushEndpoint(ok), ok);
  for (const no of ['http://fcm.googleapis.com/fcm/send/abc', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'not a url', ''])
    assert.ok(!isPushEndpoint(no), no);
});

test('pushTitle is one short line', () => {
  assert.equal(pushTitle('  Standup\nstarts   at 3:44 PM '), 'Standup starts at 3:44 PM');
  assert.equal(pushTitle('x'.repeat(500)).length, 120);
  assert.equal(pushTitle('  '), 'Nefertiti');
});

test('the server key pair is made once and reused', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vapid-'));
  try {
    const a = await loadVapidKeys(dir);
    assert.ok(a.publicKey.length > 80 && a.privateKey.length > 40);
    assert.deepEqual(await loadVapidKeys(dir), a);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the mock sender records what it was asked to send and reports a dropped subscription', async () => {
  const lines: string[] = [];
  const push = createMockPush((l) => lines.push(l));
  const target = { endpoint: 'https://fcm.googleapis.com/fcm/send/ok', p256dh: 'k', auth: 'a' };
  assert.deepEqual(await push.send(target, { title: 'Hello', tag: 't' }), { ok: true, gone: false, status: 201 });
  assert.deepEqual(await push.send({ ...target, endpoint: 'https://fcm.googleapis.com/fcm/send/gone' }, { title: 'Hello', tag: 't' }), { ok: false, gone: true, status: 410 });
  assert.equal(push.sent.length, 2);
  assert.match(lines[0]!, /mock push to fcm\.googleapis\.com: Hello/);
});

test('a test says why a phone did not get it, even when a browser did', () => {
  assert.equal(testProblem({ browsers: 1, phones: 1, problems: [] }), null);
  assert.match(testProblem({ browsers: 0, phones: 0, problems: [] })!, /No browser or phone/);
  assert.match(testProblem({ browsers: 0, phones: 0, problems: ['Apple said no.'] })!, /^It did not reach your phone\. Apple said no\.$/);
  assert.match(testProblem({ browsers: 1, phones: 0, problems: ['Apple said no.'] })!, /^It reached 1 browser, but not every phone\. Apple said no\.$/);
});
