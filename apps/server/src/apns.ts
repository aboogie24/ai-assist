import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { connect } from 'node:http2';
import { pushTitle, type PushMessage } from './push.ts';

// Push to the owner's iPhone, sent from this server straight to Apple (APNs). Apple can read what is sent, unlike
// a browser push, so only the title goes: the same one line a browser notification shows, never the body.

export interface ApnsConfig {
  /** The APNs signing key (.p8) from the Apple developer account. */
  key: KeyObject;
  keyId: string;
  teamId: string;
  /** The app's bundle identifier. */
  topic: string;
}

export interface ApnsDevice {
  token: string;
  /** A build run from Xcode registers with Apple's sandbox; TestFlight and App Store builds with production. */
  sandbox: boolean;
}

export interface ApnsSender {
  /** `gone` means Apple no longer knows this device token and it should be forgotten. */
  send(device: ApnsDevice, message: PushMessage): Promise<{ ok: boolean; gone: boolean; status: number; reason?: string }>;
}

/** A device token as Apple hands it out: hex, 64 characters today and allowed to grow. */
export const isDeviceToken = (token: string) => /^[0-9a-f]{64,200}$/.test(token);

/**
 * Reads the key from a setting. Accepted as the file's text (line breaks may be written as \n) or as the whole
 * file in base64, which fits on one line of an .env file or a Secret.
 */
export function readApnsKey(raw: string): KeyObject {
  const text = raw.includes('PRIVATE KEY') ? raw.replace(/\\n/g, '\n') : Buffer.from(raw, 'base64').toString('utf8');
  return createPrivateKey(text.trim());
}

/** Null when push to phones is not set up. Throws, with the setting's name, when it is set up wrongly. */
export function apnsConfig(env: { apnsKey: string; apnsKeyId: string; apnsTeamId: string; apnsTopic: string }): ApnsConfig | null {
  if (!env.apnsKey && !env.apnsKeyId && !env.apnsTeamId) return null;
  if (!env.apnsKey || !env.apnsKeyId || !env.apnsTeamId) throw new Error('Push to the phone needs APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID together.');
  let key: KeyObject;
  try {
    key = readApnsKey(env.apnsKey);
  } catch {
    throw new Error('APNS_KEY is not a key this server can read. Use the .p8 file from Apple, as its text or in base64.');
  }
  if (key.asymmetricKeyType !== 'ec') throw new Error('APNS_KEY is not the kind of key Apple issues for push (an EC key in a .p8 file).');
  return { key, keyId: env.apnsKeyId.trim(), teamId: env.apnsTeamId.trim(), topic: env.apnsTopic.trim() };
}

/**
 * Why Apple did not take a notification, in words the owner can act on. Apple answers with a status and a short
 * reason; status 0 means the request never got an answer.
 */
export function apnsProblem(status: number, reason?: string): string {
  if (status === 0) return 'This server could not reach Apple. Check that it can make outgoing connections to api.push.apple.com on port 443.';
  if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') return 'Apple no longer knows that phone. Open the app on it once and it registers again.';
  if (reason === 'DeviceTokenNotForTopic' || reason === 'TopicDisallowed' || reason === 'BadTopic' || reason === 'MissingTopic') return 'The app on that phone does not match APNS_TOPIC on this server. It must be the app\'s bundle identifier.';
  if (reason === 'BadEnvironmentKeyInToken') return 'The Apple key on this server is for the other environment. A TestFlight or App Store app needs a key that covers Production.';
  if (reason === 'InvalidProviderToken' || reason === 'ExpiredProviderToken' || reason === 'MissingProviderToken') return 'Apple did not accept this server\'s key. Check that APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID belong together and the key has not been revoked.';
  if (status === 429 || reason === 'TooManyRequests' || reason === 'TooManyProviderTokenUpdates') return 'Apple is turning this server away for sending too often. Try again in a while.';
  if (status >= 500) return 'Apple had a problem of its own. Try again in a while.';
  return `Apple refused it${reason ? ` (${reason})` : ''}.`;
}

const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/** The signed pass Apple asks for with each request: who is sending (team, key) and when it was made. */
export function apnsToken(config: Pick<ApnsConfig, 'key' | 'keyId' | 'teamId'>, now: Date): string {
  const head = b64(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
  const claims = b64(JSON.stringify({ iss: config.teamId, iat: Math.floor(now.getTime() / 1000) }));
  const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: config.key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${claims}.${b64(signature)}`;
}

/** What Apple is sent. The title only; `body` is where the app looks for what to open when it is tapped. */
export function apnsPayload(message: PushMessage): string {
  return JSON.stringify({ aps: { alert: { title: pushTitle(message.title) } }, ...(message.messageId ? { body: { messageId: message.messageId } } : {}) });
}

/** Replaces an earlier notification with the same tag. Apple allows 64 bytes. */
export const collapseId = (tag: string) => Buffer.from(tag).subarray(0, 64).toString('utf8').replace(/�+$/, '');

const HOSTS = { live: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
/** Apple refuses a pass older than an hour and one renewed more than every 20 minutes. */
const TOKEN_LIFE_MS = 40 * 60_000;

export function createApns(config: ApnsConfig): ApnsSender {
  let pass: { value: string; at: number } | null = null;
  const token = () => {
    const now = Date.now();
    if (!pass || now - pass.at > TOKEN_LIFE_MS) pass = { value: apnsToken(config, new Date(now)), at: now };
    return pass.value;
  };
  return {
    send(device, message) {
      return new Promise((resolve) => {
        const client = connect(device.sandbox ? HOSTS.sandbox : HOSTS.live);
        let settled = false;
        const done = (result: { ok: boolean; gone: boolean; status: number; reason?: string }) => {
          if (settled) return;
          settled = true;
          client.close();
          resolve(result);
        };
        client.on('error', () => done({ ok: false, gone: false, status: 0 }));
        client.setTimeout(15_000, () => {
          done({ ok: false, gone: false, status: 0 });
          client.destroy();
        });
        const req = client.request({
          ':method': 'POST',
          ':path': `/3/device/${device.token}`,
          authorization: `bearer ${token()}`,
          'apns-topic': config.topic,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + 6 * 3600),
          'apns-collapse-id': collapseId(message.tag),
          'content-type': 'application/json',
        });
        let status = 0;
        let text = '';
        req.on('response', (headers) => (status = Number(headers[':status'] ?? 0)));
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => (text += chunk));
        req.on('error', () => done({ ok: false, gone: false, status: 0 }));
        req.on('end', () => {
          let reason: string | undefined;
          try {
            reason = text ? (JSON.parse(text) as { reason?: string }).reason : undefined;
          } catch {}
          // 410: the app was removed from that phone. BadDeviceToken: the token is not one this app was given.
          done({ ok: status === 200, gone: status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered', status, reason });
        });
        req.end(apnsPayload(message));
      });
    },
  };
}

/** Sends nothing and remembers what it was asked to send. For testing without Apple. */
export function createMockApns(log: (line: string) => void): ApnsSender & { sent: { token: string; title: string }[] } {
  const sent: { token: string; title: string }[] = [];
  return {
    sent,
    async send(device, message) {
      const gone = device.token.startsWith('dead');
      sent.push({ token: device.token, title: pushTitle(message.title) });
      log(`mock push to a phone (${device.sandbox ? 'sandbox' : 'live'}): ${pushTitle(message.title)}${gone ? ' (device gone)' : ''}`);
      return { ok: !gone, gone, status: gone ? 410 : 200 };
    },
  };
}
