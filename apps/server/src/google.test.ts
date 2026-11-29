import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SourceError } from './connectors.ts';
import { createGoogle, htmlToText, mailBody } from './google.ts';

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const NOW = new Date('2026-12-01T12:00:00Z');

function fakeGoogle(routes: (url: string, init: RequestInit) => Response | undefined) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(init.body as string);
      if (form.get('refresh_token') === 'revoked') return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json(form.get('grant_type') === 'authorization_code' ? { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } : { access_token: 'at', expires_in: 3600 });
    }
    return routes(url, init) ?? new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { google: createGoogle({ clientId: 'cid', clientSecret: 'secret', fetch: fake, now: () => NOW }), seen };
}

test('authUrl asks for one read-only scope, offline, with the state', () => {
  const { google } = fakeGoogle(() => undefined);
  const url = new URL(google.authUrl('gmail', 'st4te', 'http://localhost:3000/api/connectors/google/callback'));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('state'), 'st4te');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.ok(!url.search.includes('secret'));
  assert.equal(new URL(google.authUrl('gcal', 's', 'http://x')).searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.readonly');
});

test('exchange posts the code with the client secret and returns the refresh token', async () => {
  const { google, seen } = fakeGoogle(() => undefined);
  assert.deepEqual(await google.exchange('the-code', 'http://localhost:3000/cb'), { refreshToken: 'rt' });
  const form = new URLSearchParams(seen[0]!.init.body as string);
  assert.equal(form.get('code'), 'the-code');
  assert.equal(form.get('client_secret'), 'secret');
  assert.equal(form.get('redirect_uri'), 'http://localhost:3000/cb');
});

test('events reads ticked calendars, skips cancelled and declined, and maps times', async () => {
  const { google, seen } = fakeGoogle((url) => {
    if (url.includes('/users/me/calendarList'))
      return Response.json({ items: [{ id: 'me@x.test', summary: 'Me', primary: true }, { id: 'hidden', summary: 'Hidden', selected: false }, { id: 'team', summary: 'Team', selected: true }] });
    if (url.includes('/calendars/me%40x.test/events'))
      return Response.json({
        items: [
          { id: 'a', summary: 'Dentist', start: { dateTime: '2026-12-02T15:00:00Z' }, end: { dateTime: '2026-12-02T16:00:00Z' }, location: '12 Main St', description: '<b>Bring</b> the form', htmlLink: 'https://calendar.google.com/e/a', updated: '2026-11-30T00:00:00Z', attendees: [{ self: true, responseStatus: 'needsAction' }, { displayName: 'Dr. Lee' }] },
          { id: 'b', status: 'cancelled', summary: 'Gone' },
          { id: 'c', summary: 'Declined', start: { date: '2026-12-03' }, attendees: [{ self: true, responseStatus: 'declined' }] },
        ],
      });
    if (url.includes('/calendars/team/events')) return Response.json({ items: [{ id: 'd', summary: 'Offsite', start: { date: '2026-12-05' }, end: { date: '2026-12-07' } }] });
    return undefined;
  });
  const events = await google.events('rt');
  assert.deepEqual(events.map((e) => e.title), ['Dentist', 'Offsite']);
  const d = events[0]!;
  assert.equal(d.externalId, 'me@x.test:a');
  assert.equal(d.kind, 'event');
  assert.equal(d.place, 'Me');
  assert.equal(d.dueAt!.toISOString(), '2026-12-02T15:00:00.000Z');
  assert.match(d.text, /When: 2026-12-02T15:00:00Z to 2026-12-02T16:00:00Z\nWhere: 12 Main St\nWith: Dr\. Lee\nYou have not answered this invitation\.\nBring the form/);
  assert.match(events[1]!.text, /all day 2026-12-05 until 2026-12-07/);
  const eventsCall = new URL(seen.find((s) => s.url.includes('/events'))!.url);
  assert.equal(eventsCall.searchParams.get('singleEvents'), 'true');
  assert.equal(eventsCall.searchParams.get('timeMin'), '2026-11-30T12:00:00.000Z');
  assert.equal(eventsCall.searchParams.get('timeMax'), '2026-12-31T12:00:00.000Z');
  assert.equal((seen.find((s) => s.url.includes('calendarList'))!.init.headers as Record<string, string>).authorization, 'Bearer at');
  // One token refresh served every call.
  assert.equal(seen.filter((s) => s.url.includes('/token')).length, 1);
});

test('mail fetches only messages not stored yet and reads the plain-text part', async () => {
  const { google, seen } = fakeGoogle((url) => {
    if (url.includes('/messages?')) return Response.json({ messages: [{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't2' }] });
    if (url.includes('/messages/m2'))
      return Response.json({
        id: 'm2',
        threadId: 't2',
        labelIds: ['INBOX', 'UNREAD'],
        snippet: 'snip',
        internalDate: String(NOW.getTime() - 3_600_000),
        payload: {
          headers: [{ name: 'From', value: '"Dana Reyes" <dana@work.test>' }, { name: 'To', value: 'me@x.test' }, { name: 'Subject', value: 'Budget' }],
          mimeType: 'multipart/mixed',
          parts: [
            { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('Numbers attached.\n> old quoted line\nThanks') } }, { mimeType: 'text/html', body: { data: b64('<p>html</p>') } }] },
            { mimeType: 'application/pdf', filename: 'budget.pdf', body: { data: b64('PDFDATA') } },
          ],
        },
      });
    return undefined;
  });
  const { items, listed } = await google.mail('rt', new Set(['m1']));
  assert.deepEqual(listed, ['m1', 'm2']);
  assert.equal(items.length, 1);
  const m = items[0]!;
  assert.equal(m.title, 'Budget');
  assert.equal(m.place, 'Dana Reyes');
  assert.equal(m.kind, 'email');
  assert.equal(m.text, 'From: "Dana Reyes" <dana@work.test>\nTo: me@x.test\nUnread.\n\nNumbers attached.\nThanks');
  assert.equal(m.url, 'https://mail.google.com/mail/u/0/#all/t2');
  assert.ok(!seen.some((s) => s.url.includes('/messages/m1')));
  assert.match(new URL(seen.find((s) => s.url.includes('/messages?'))!.url).searchParams.get('q')!, /newer_than:14d/);
});

test('a withdrawn grant and a disabled API give readable errors', async () => {
  const { google } = fakeGoogle(() => undefined);
  await assert.rejects(google.events('revoked'), (err) => err instanceof SourceError && /expired or was withdrawn/.test(err.message));
  const off = fakeGoogle(() => Response.json({ error: { message: 'Gmail API has not been used in project 1 before or it is disabled.' } }, { status: 403 }));
  await assert.rejects(off.google.mail('rt', new Set()), /may not be enabled/);
});

test('mailBody falls back to HTML and htmlToText drops scripts and tags', () => {
  assert.equal(mailBody({ mimeType: 'text/html', body: { data: b64('<style>p{}</style><p>Hello <b>there</b></p><script>x()</script><p>Tom &amp; Ann</p>') } }), 'Hello there\nTom & Ann');
  assert.equal(mailBody(undefined), '');
  assert.equal(htmlToText('a<br>b&nbsp;c'), 'a\nb c');
});
