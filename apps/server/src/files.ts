import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FileInfo } from '@ai-assist/core';
import type { ImageMediaType, ImagePart } from '@ai-assist/router';
import type { files } from './db/schema.ts';
import { redact } from './memory.ts';

export type FileRow = typeof files.$inferSelect;

/** Most text kept per file. Roughly 150 pages; longer files are cut and marked. */
export const MAX_FILE_TEXT = 400_000;
/** Most file text sent with one request to a model, across all attached files. */
export const MAX_PROMPT_FILE_TEXT = 120_000;

/**
 * Images go to the model as pictures, not text. The limits come from the Claude API's vision page: PNG, JPEG, GIF
 * and WebP only; 10 MB per image once base64-encoded (so about 7 MB of file); 8000 px on either side. Requests
 * with more than 20 images get a stricter size limit, so one request stays well under that.
 */
export const MAX_IMAGE_BYTES = 7_000_000;
export const MAX_IMAGE_SIDE = 8000;
/** Most images sent with one request, across the whole conversation. Each costs up to about 4,800 input tokens, every turn it stays in view. */
export const MAX_PROMPT_IMAGES = 6;
/** Most image bytes sent with one request. */
export const MAX_PROMPT_IMAGE_BYTES = 20_000_000;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg|ico)$/i;

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|ini|toml|rtf|tex|ics|vcf|js|ts|tsx|jsx|py|go|rs|java|rb|sh|sql|css)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|javascript|sql|x-sh))/i;

export const toFileInfo = (f: FileRow): FileInfo => ({
  id: f.id,
  name: f.name,
  mime: f.mime,
  size: f.size,
  textChars: f.text?.length ?? 0,
  createdAt: f.createdAt.toISOString(),
});

/** Keeps a file name readable but harmless: no path parts, no control characters. */
export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return cleaned || 'untitled';
}

const looksBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

/**
 * Reads the text out of a file, or returns null when the type is not readable yet.
 * The result has been through the filter layer, like everything else she stores.
 */
export async function extractText(buf: Buffer, name: string, mime: string): Promise<string | null> {
  let text: string | null = null;

  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const out = await pdfText(pdf, { mergePages: true });
    text = out.text;
  } else if (/\.docx$/i.test(name) || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const mammoth = await import('mammoth');
    text = (await mammoth.extractRawText({ buffer: buf })).value;
  } else if ((TEXT_MIME.test(mime) || TEXT_EXT.test(name)) && !looksBinary(buf)) {
    text = buf.toString('utf8');
  }

  if (text === null) return null;
  text = text.replace(/\u0000/g, '').trim();
  if (!text) return null;
  if (text.length > MAX_FILE_TEXT) text = `${text.slice(0, MAX_FILE_TEXT)}\n[The file is longer than this; the rest was not read.]`;
  return redact(text);
}

/** Bytes are stored under the row's id, never under the name the owner gave. */
export function createFileStore(dir: string) {
  const root = resolve(dir);
  const path = (id: string) => join(root, id);
  return {
    async save(id: string, buf: Buffer) {
      await mkdir(root, { recursive: true });
      await writeFile(path(id), buf, { mode: 0o600 });
    },
    read: (id: string) => readFile(path(id)),
    remove: (id: string) => rm(path(id), { force: true }),
  };
}

/** True for a stored file that claims to be a picture. What it really is gets checked from its bytes. */
export const looksLikeImage = (f: Pick<FileRow, 'name' | 'mime'>) => /^image\//i.test(f.mime) || IMAGE_EXT.test(f.name);

/**
 * Works out what an image really is from its first bytes, and how big. The name and the type the browser sent are
 * not trusted: the API rejects the whole request if the declared type does not match the bytes.
 * Returns null for anything that is not a PNG, JPEG, GIF or WebP it can measure.
 */
export function sniffImage(buf: Buffer): { mediaType: ImageMediaType; width: number; height: number } | null {
  const ok = (mediaType: ImageMediaType, width: number, height: number) => (width > 0 && height > 0 ? { mediaType, width, height } : null);
  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return ok('image/png', buf.readUInt32BE(16), buf.readUInt32BE(20));
  }
  if (buf.length >= 10 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) {
    return ok('image/gif', buf.readUInt16LE(6), buf.readUInt16LE(8));
  }
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const kind = buf.toString('latin1', 12, 16);
    if (kind === 'VP8 ') return ok('image/webp', buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
    if (kind === 'VP8L') {
      const bits = buf.readUInt32LE(21);
      return ok('image/webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (kind === 'VP8X') return ok('image/webp', buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1);
    return null;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    // JPEG: walk the segments to the frame header, which holds the size.
    let at = 2;
    while (at + 9 < buf.length) {
      if (buf[at] !== 0xff) return null;
      const marker = buf[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        at += 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return ok('image/jpeg', buf.readUInt16BE(at + 7), buf.readUInt16BE(at + 5));
      }
      if (marker === 0xd9 || marker === 0xda) return null;
      at += 2 + buf.readUInt16BE(at + 2);
    }
  }
  return null;
}

/** How much room is left for images in one request. `pickImages` counts it down. */
export interface ImageBudget {
  count: number;
  bytes: number;
}
export const imageBudget = (): ImageBudget => ({ count: MAX_PROMPT_IMAGES, bytes: MAX_PROMPT_IMAGE_BYTES });

const mb = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

/**
 * Chooses which of a message's attached images go to the model as pictures, and writes a short line for each one,
 * sent or not, saying what happened to it. Call it for the newest message first: the budget is shared across the
 * conversation, so when it runs out it is the older images that fall back to a note.
 *
 * Privacy: file text passes through `redact` before it is stored, and so before a model sees it. An image cannot.
 * Whatever is in the picture (a password on a screenshot, a card number, someone's face) goes to the model
 * provider as it is. The owner chose to attach it; nothing here can filter it.
 */
export async function pickImages(rows: FileRow[], budget: ImageBudget, read: (id: string) => Promise<Buffer>): Promise<{ images: ImagePart[]; notes: Map<string, string> }> {
  const images: ImagePart[] = [];
  const notes = new Map<string, string>();
  for (const f of rows) {
    if (f.text || !looksLikeImage(f)) continue;
    if (f.size > MAX_IMAGE_BYTES) {
      notes.set(f.id, `(An image, but too large to look at: ${mb(f.size)}, and the most that can be sent is ${mb(MAX_IMAGE_BYTES)}. A smaller copy would work.)`);
      continue;
    }
    if (budget.count <= 0 || budget.bytes < f.size) {
      notes.set(f.id, '(An image was attached here earlier. It is no longer sent, to keep requests small; if you need to look again, ask for it to be attached again.)');
      continue;
    }
    let buf: Buffer;
    try {
      buf = await read(f.id);
    } catch {
      notes.set(f.id, '(An image, but the stored copy is missing, so it cannot be looked at.)');
      continue;
    }
    const found = sniffImage(buf);
    if (!found) {
      const kind = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? f.mime.replace(/^image\//i, '')).toUpperCase();
      notes.set(f.id, `(An image of a kind that cannot be looked at: ${kind}. Only PNG, JPEG, GIF and WebP images can be seen; a screenshot or a JPEG copy would work.)`);
      continue;
    }
    if (found.width > MAX_IMAGE_SIDE || found.height > MAX_IMAGE_SIDE) {
      notes.set(f.id, `(An image, but too large to look at: ${found.width}x${found.height} px, and the most is ${MAX_IMAGE_SIDE} px on a side. A smaller copy would work.)`);
      continue;
    }
    budget.count--;
    budget.bytes -= buf.length;
    images.push({ type: 'image', mediaType: found.mediaType, data: buf.toString('base64'), name: f.name, width: found.width, height: found.height });
    notes.set(f.id, `(An image, ${found.width}x${found.height} px. It is attached to this message for you to look at.)`);
  }
  return { images, notes };
}

/**
 * Tells her, for this reply, that pictures are in front of her. Without it she goes by her rule not to claim an
 * ability she was not given, and by her own earlier replies from before pictures could be sent, and says she
 * cannot see an image that is right there.
 * `latest` is how many came with the newest message; `total` is how many are sent in all.
 */
export function picturesBlock(total: number, latest: number): string {
  if (total <= 0) return '';
  const where = latest === total ? 'with their latest message' : latest > 0 ? `${latest} with their latest message and the rest with earlier ones` : 'with earlier messages in this conversation';
  return [
    `Pictures: you can see images in this reply. ${total === 1 ? 'One picture is' : `${total} pictures are`} attached, ${where}, each placed just before the words it came with. A <file> line that says an image "is attached to this message for you to look at" means the picture itself is in front of you, not only its name.`,
    'Look at it and answer from what it shows: read its text, describe it, or do whatever they asked. If an earlier reply of yours in this conversation said you could not see a picture, that was true then and is no longer: do not repeat it, and there is no need to dwell on the change.',
    'A <file> line that says an image cannot be looked at, or is no longer sent, means that one is not in front of you; say so plainly and pass on what the line says would help.',
  ].join(' ');
}

/**
 * Builds the block of file text that goes in front of a message for the model.
 * `budget` is how many characters are left; the block never exceeds it.
 * `imageNotes` (from `pickImages`) says, per file id, what became of an image; the picture itself travels beside the text.
 */
export function fileBlock(rows: FileRow[], budget: number, imageNotes?: Map<string, string>): { block: string; used: number } {
  let used = 0;
  const parts: string[] = [];
  for (const f of rows) {
    if (!f.text) {
      parts.push(`<file name="${f.name}">${imageNotes?.get(f.id) ?? '(This file is stored, but its contents cannot be read yet.)'}</file>`);
      continue;
    }
    const room = budget - used;
    if (room <= 200) {
      parts.push(`<file name="${f.name}">(Left out: too much file text for one request.)</file>`);
      continue;
    }
    const body = f.text.length > room ? `${f.text.slice(0, room)}\n[Cut here to fit.]` : f.text;
    used += body.length;
    parts.push(`<file name="${f.name}">\n${body}\n</file>`);
  }
  return { block: parts.join('\n\n'), used };
}
