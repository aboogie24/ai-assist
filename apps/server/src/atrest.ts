import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { customType } from 'drizzle-orm/pg-core';
import { tokens } from './memory.ts';

// Encryption at rest. The text of every memory, of every memory's earlier wordings, and of every private note,
// card, event and email is stored encrypted with a key that is not in the database (SECRETS_KEY). Someone who
// gets the database alone (a stolen disk, a copied volume, a dump) cannot read it.
//
// What this does not do: protect against someone who has the running server or its key, and it does not cover
// conversations, uploaded files, or who and what a memory is about (the subject and Atlas names stay readable,
// because the database has to group and match by them).
//
// How it stays out of the way: the columns below decrypt themselves whenever they are read through the query
// builder, so the rest of the server works with plain text and cannot forget to decrypt.

const PREFIX = 'enc:v1:';
/** Shown in place of a value that cannot be decrypted, so one damaged row does not take the whole server down. */
export const UNREADABLE = '[cannot be read: it was encrypted with a different key]';

let dataKey: Buffer | null = null;
let termKey: Buffer | null = null;

const textKeyOf = (key: Buffer) => createHmac('sha256', key).update('nefertiti at rest: text').digest();

/** Called once at start, before any query. Separate keys are derived for the text and for the search index. */
export function setAtRestKey(key: Buffer) {
  dataKey = textKeyOf(key);
  termKey = createHmac('sha256', key).update('nefertiti at rest: terms').digest();
}

/** Decrypts with a key other than the loaded one. Only for moving from an old key to a new one at start. */
export function openTextWith(key: Buffer, stored: string): string {
  const held = dataKey;
  dataKey = textKeyOf(key);
  try {
    return openTextStrict(stored);
  } finally {
    dataKey = held;
  }
}

export const isSealed = (value: string) => value.startsWith(PREFIX);

/** Encrypts a text (AES-256-GCM, a fresh nonce each time). Refuses to run without a key rather than store it plain. */
export function sealText(plain: string): string {
  if (!dataKey) throw new Error('The encryption key has not been loaded.');
  if (isSealed(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${body.toString('base64')}`;
}

/** Decrypts, throwing if the key is wrong or the value was altered. Text that was never encrypted passes through. */
export function openTextStrict(stored: string): string {
  if (!isSealed(stored)) return stored;
  if (!dataKey) throw new Error('The encryption key has not been loaded.');
  const [iv, tag, body] = stored.slice(PREFIX.length).split(':');
  if (!iv || !tag || body === undefined) throw new Error('Unreadable value.');
  const decipher = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

export function openText(stored: string): string {
  try {
    return openTextStrict(stored);
  } catch {
    return UNREADABLE;
  }
}

/** A text column that is always stored encrypted: memories and their earlier wordings. */
export const sealedText = customType<{ data: string; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => sealText(value),
  fromDriver: (value) => openText(value),
});

/**
 * A text column that is encrypted only for some rows (private items): it decrypts whatever it finds encrypted and
 * stores what it is given. The one place that writes these rows decides, with `sealText`.
 */
export const maybeSealedText = customType<{ data: string; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => value,
  fromDriver: (value) => openText(value),
});

/** Words kept for one item in the search index. */
const MAX_TERMS = 400;

/**
 * A search index that does not hold the words. Each word of a private item is stored as a keyed hash, so the
 * database can tell that an item contains the word being searched for without being able to say what any word is.
 * It still shows which items share a word, and how many distinct words an item has.
 */
export function blindTerms(text: string): string[] {
  if (!termKey) throw new Error('The encryption key has not been loaded.');
  const key = termKey;
  return [...tokens(text)].slice(0, MAX_TERMS).map((t) => createHmac('sha256', key).update(t).digest('hex').slice(0, 16));
}
