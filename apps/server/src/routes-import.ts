import { type ImportSummary } from '@ai-assist/core';
import { eq, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { conversations, factHistory, facts, messages } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { ExportFile, planImport } from './import.ts';

/** Rows written per statement, so a large file does not become one enormous query. */
const BATCH = 500;
const batches = <T>(all: T[]): T[][] => Array.from({ length: Math.ceil(all.length / BATCH) }, (_, i) => all.slice(i * BATCH, (i + 1) * BATCH));

export function importRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;

  // Takes an export file back in. Without ?apply=1 nothing is written: the answer says what would be added, so
  // the owner sees the numbers before agreeing. It only adds; nothing already here is changed or removed.
  app.post<{ Querystring: { apply?: string; conversations?: string } }>('/import', async (req): Promise<ImportSummary> => {
    const user = await ctx.requireUser(req);
    if (!req.isMultipart()) throw new HttpError(400, 'invalid_input', 'Send the export file as multipart form data.');
    const part = await req.file();
    if (!part) throw new HttpError(400, 'invalid_input', 'No file was sent.');
    let buf: Buffer;
    try {
      buf = await part.toBuffer();
    } catch {
      throw new HttpError(413, 'too_large', `That file is larger than ${env.maxUploadMb} MB.`);
    }
    let json: unknown;
    try {
      json = JSON.parse(buf.toString('utf8'));
    } catch {
      throw new HttpError(400, 'invalid_input', 'That is not an export file: it is not JSON.');
    }
    const file = ExportFile.safeParse(json);
    if (!file.success) throw new HttpError(400, 'invalid_input', 'That is not an export file from Nefertiti.');

    const apply = req.query.apply === '1';
    const withConversations = req.query.conversations !== '0';
    const summary = (applied: boolean, plan: ReturnType<typeof planImport>): ImportSummary => ({
      applied,
      exportedAt: file.data.exportedAt,
      from: file.data.owner.name,
      memories: plan.counts.memories,
      conversations: plan.counts.conversations,
    });

    const look = async (tx: Pick<typeof db, 'select'>) => {
      // Deleted memories are read too: one the owner removed here is not brought back.
      const haveFacts = await tx.select({ subject: facts.subject, text: facts.text }).from(facts).where(eq(facts.userId, user.id));
      const haveConversations = await tx.select({ id: conversations.id, title: conversations.title, createdAt: conversations.createdAt }).from(conversations).where(eq(conversations.userId, user.id));
      return planImport(file.data, { facts: haveFacts, conversations: haveConversations }, { conversations: withConversations });
    };
    if (!apply) return summary(false, await look(db));

    // Planned again inside the transaction, so two imports at once cannot both add the same memory.
    return db.transaction(async (tx) => {
      await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${`import:${user.id}`}))`);
      const plan = await look(tx);
      const now = new Date();
      for (const group of batches(plan.facts)) {
        const made = await tx
          .insert(facts)
          .values(group.map((f) => ({ userId: user.id, text: f.text, subject: f.subject, sensitivity: f.sensitivity, source: f.source, createdAt: f.createdAt, updatedAt: f.updatedAt })))
          .returning({ id: facts.id });
        const history = group.flatMap((f, i) => [
          ...f.history.map((h) => ({ factId: made[i]!.id, change: h.change, previousText: h.previousText, createdAt: h.createdAt })),
          { factId: made[i]!.id, change: 'Imported from an export', previousText: null, createdAt: now },
        ]);
        for (const some of batches(history)) await tx.insert(factHistory).values(some);
      }
      for (const group of batches(plan.conversations)) {
        const made = await tx
          .insert(conversations)
          .values(group.map((c) => ({ userId: user.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt })))
          .returning({ id: conversations.id });
        const all = group.flatMap((c, i) => c.messages.map((m) => ({ conversationId: made[i]!.id, role: m.role, content: m.content, model: m.model, taskClass: m.taskClass, createdAt: m.createdAt })));
        for (const some of batches(all)) await tx.insert(messages).values(some);
      }
      return summary(true, plan);
    });
  });
}
