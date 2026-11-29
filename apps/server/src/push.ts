import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';

// Web Push: notifications sent from this server to the owner's browser. The text is encrypted for that browser,
// so the relay that carries it (run by the browser's maker) cannot read it.

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** What a notification says. Only a title: the body of a brief never leaves the server this way. */
export interface PushMessage {
  title: string;
  /** Replaces an earlier notification with the same tag instead of stacking. */
  tag: string;
  /** The reply in the Stream to open when the notification is clicked. An id only; it says nothing by itself. */
  messageId?: string | null;
}

export interface PushSender {
  publicKey: string;
  /** `gone` means the browser has dropped this subscription and it should be forgotten. */
  send(target: PushTarget, message: PushMessage): Promise<{ ok: boolean; gone: boolean; status: number }>;
}

/** The relays browsers use. The endpoint comes from the browser, so it is checked before this server calls it. */
const RELAYS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /^push\.api\.engagement\.[a-z.]+$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.username && !url.port && RELAYS.some((r) => r.test(url.hostname));
  } catch {
    return false;
  }
}

/** Notification titles are short and plain: no line breaks, nothing that could run long on a lock screen. */
export const pushTitle = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Nefertiti';

/**
 * The key pair that identifies this server to the relays. Made once and kept beside the uploaded files;
 * a new pair would silently break every browser already subscribed.
 */
export async function loadVapidKeys(filesDir: string): Promise<{ publicKey: string; privateKey: string }> {
  const file = path.join(filesDir, '.vapid.json');
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as { publicKey?: unknown; privateKey?: unknown };
    if (typeof saved.publicKey === 'string' && typeof saved.privateKey === 'string') return { publicKey: saved.publicKey, privateKey: saved.privateKey };
  } catch {}
  const keys = generateVAPIDKeys();
  await mkdir(filesDir, { recursive: true });
  await writeFile(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

export function createPush(keys: { publicKey: string; privateKey: string }, subject: string): PushSender {
  return {
    publicKey: keys.publicKey,
    async send(target, message) {
      try {
        const res = await sendNotification(
          { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
          JSON.stringify({ title: pushTitle(message.title), tag: message.tag, messageId: message.messageId ?? undefined }),
          { vapidDetails: { subject, ...keys }, TTL: 6 * 3600, urgency: 'normal', timeout: 15_000 },
        );
        return { ok: res.statusCode < 300, gone: false, status: res.statusCode };
      } catch (err) {
        const status = err instanceof WebPushError ? err.statusCode : 0;
        return { ok: false, gone: status === 404 || status === 410, status };
      }
    },
  };
}

/** Sends nothing and remembers what it was asked to send. For testing without a real browser. */
export function createMockPush(log: (line: string) => void): PushSender & { sent: { endpoint: string; title: string }[] } {
  const sent: { endpoint: string; title: string }[] = [];
  return {
    publicKey: 'BMockPublicKeyForTestingOnlyNotARealKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    sent,
    async send(target, message) {
      const gone = target.endpoint.endsWith('/gone');
      sent.push({ endpoint: target.endpoint, title: pushTitle(message.title) });
      log(`mock push to ${new URL(target.endpoint).hostname}: ${pushTitle(message.title)}${gone ? ' (subscription gone)' : ''}`);
      return { ok: !gone, gone, status: gone ? 410 : 201 };
    },
  };
}
