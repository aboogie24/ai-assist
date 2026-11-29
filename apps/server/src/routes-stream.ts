import type { StreamItem, StreamPage } from '@ai-assist/core';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { conversations, factHistory, facts, files, messages } from './db/schema.ts';
import { cleanName, createFileStore, extractText, toFileInfo } from './files.ts';
import { HttpError, type Ctx } from './http.ts';
import { toMessages } from './store.ts';

const PAGE = 80;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export function streamRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const store = createFileStore(env.filesDir);

  // The day as one timeline: what was said, what she learned or changed, what was added.
  app.get<{ Querystring: { before?: string } }>('/stream', async (req): Promise<StreamPage> => {
    const user = await ctx.requireUser(req);
    const before = req.query.before ? new Date(req.query.before) : new Date(Date.now() + 60_000);
    if (Number.isNaN(before.getTime())) throw new HttpError(400, 'invalid_input', 'before: not a date.');

    const [msgRows, memRows, fileRows] = await Promise.all([
      db
        .select({ m: messages })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(eq(conversations.userId, user.id), lt(messages.createdAt, before)))
        .orderBy(desc(messages.createdAt))
        .limit(PAGE + 1),
      db
        .select({ h: factHistory, f: facts })
        .from(factHistory)
        .innerJoin(facts, eq(facts.id, factHistory.factId))
        .where(and(eq(facts.userId, user.id), lt(factHistory.createdAt, before)))
        .orderBy(desc(factHistory.createdAt))
        .limit(PAGE + 1),
      db
        .select()
        .from(files)
        .where(and(eq(files.userId, user.id), lt(files.createdAt, before)))
        .orderBy(desc(files.createdAt))
        .limit(PAGE + 1),
    ]);

    const dto = await toMessages(db, user.id, msgRows.map((r) => r.m));
    const all: StreamItem[] = [
      ...msgRows.map((r, i): StreamItem => ({ kind: 'message', id: r.m.id, at: r.m.createdAt.toISOString(), conversationId: r.m.conversationId, message: dto[i]! })),
      ...memRows.map(
        (r): StreamItem => ({
          kind: 'memory',
          id: r.h.id,
          at: r.h.createdAt.toISOString(),
          change: r.h.change,
          factId: r.f.id,
          text: r.f.text,
          subject: r.f.subject,
          sensitivity: r.f.sensitivity,
          previousText: r.h.previousText,
        }),
      ),
      ...fileRows.map((f): StreamItem => ({ kind: 'file', id: f.id, at: f.createdAt.toISOString(), file: toFileInfo(f) })),
    ];
    // Newest first to cut the page, then oldest first for reading.
    all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const page = all.slice(0, PAGE);
    return { items: page.reverse(), hasMore: all.length > PAGE };
  });

  app.get('/files', async (req) => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(files).where(eq(files.userId, user.id)).orderBy(desc(files.createdAt)).limit(500);
    return rows.map(toFileInfo);
  });

  app.post('/files', async (req) => {
    const user = await ctx.requireUser(req);
    if (!req.isMultipart()) throw new HttpError(400, 'invalid_input', 'Send the file as multipart form data.');
    const part = await req.file();
    if (!part) throw new HttpError(400, 'invalid_input', 'No file was sent.');
    let buf: Buffer;
    try {
      buf = await part.toBuffer();
    } catch {
      throw new HttpError(413, 'too_large', `That file is larger than ${env.maxUploadMb} MB.`);
    }
    if (buf.length === 0) throw new HttpError(400, 'invalid_input', 'That file is empty.');

    const name = cleanName(part.filename);
    const mime = part.mimetype || 'application/octet-stream';
    let text: string | null = null;
    try {
      text = await extractText(buf, name, mime);
    } catch (err) {
      // A file she cannot read is still worth keeping.
      req.log.warn({ err }, 'could not read text from upload');
    }
    const [row] = await db.insert(files).values({ userId: user.id, name, mime, size: buf.length, text }).returning();
    try {
      await store.save(row!.id, buf);
    } catch (err) {
      await db.delete(files).where(eq(files.id, row!.id));
      throw err;
    }
    return toFileInfo(row!);
  });

  async function findFile(userId: string, id: string) {
    if (!isUuid(id)) throw new HttpError(404, 'not_found', 'No such file.');
    const [row] = await db.select().from(files).where(and(eq(files.id, id), eq(files.userId, userId))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such file.');
    return row;
  }

  app.get<{ Params: { id: string } }>('/files/:id/content', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const row = await findFile(user.id, req.params.id);
    let buf: Buffer;
    try {
      buf = await store.read(row.id);
    } catch {
      throw new HttpError(404, 'not_found', 'The stored copy of this file is missing.');
    }
    // Always a download, never rendered in the page: an uploaded HTML file must not run as this site.
    reply.header('content-type', 'application/octet-stream');
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(buf);
  });

  app.delete<{ Params: { id: string } }>('/files/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const row = await findFile(user.id, req.params.id);
    await db.delete(files).where(eq(files.id, row.id));
    await store.remove(row.id);
    return { ok: true };
  });
}

/** The owner's files for these ids, in the order given. Unknown ids are dropped. */
export async function filesByIds(db: Ctx['db'], userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db.select().from(files).where(and(eq(files.userId, userId), inArray(files.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r) => r !== undefined);
}
