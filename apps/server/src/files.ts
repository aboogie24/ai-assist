import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FileInfo } from '@ai-assist/core';
import type { files } from './db/schema.ts';
import { redact } from './memory.ts';

export type FileRow = typeof files.$inferSelect;

/** Most text kept per file. Roughly 150 pages; longer files are cut and marked. */
export const MAX_FILE_TEXT = 400_000;
/** Most file text sent with one request to a model, across all attached files. */
export const MAX_PROMPT_FILE_TEXT = 120_000;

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

/**
 * Builds the block of file text that goes in front of a message for the model.
 * `budget` is how many characters are left; the block never exceeds it.
 */
export function fileBlock(rows: FileRow[], budget: number): { block: string; used: number } {
  let used = 0;
  const parts: string[] = [];
  for (const f of rows) {
    if (!f.text) {
      parts.push(`<file name="${f.name}">(This file is stored, but its contents cannot be read yet.)</file>`);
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
