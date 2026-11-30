import { FactInput, FactPatch, type InferencePage, type UsageSummary } from '@ai-assist/core';
import { z } from 'zod';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { conversations, factHistory, facts, inferenceRejections, messages, files, modelCalls } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { finalSensitivity, redact } from './memory.ts';
import { activeFacts, inferencesFor, monthSpendUsd, toFacts } from './store.ts';

export function memoryRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;

  async function ownFact(userId: string, id: string) {
    const [row] = await db
      .select()
      .from(facts)
      .where(and(eq(facts.id, id), eq(facts.userId, userId)))
      .limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such memory.');
    return row;
  }

  // ----- what she has worked out from the memories -----
  const inferencePage = async (userId: string, ownerName: string): Promise<InferencePage> => {
    const worked = await inferencesFor(db, userId, ownerName);
    return {
      inferred: worked.inferred.map((i) => ({ key: i.key, kind: i.kind, text: i.text, because: i.because, sensitivity: i.sensitivity })),
      refused: worked.refused,
    };
  };

  app.get('/inferences', async (req): Promise<InferencePage> => {
    const user = await ctx.requireUser(req);
    return inferencePage(user.id, user.name);
  });

  // "That is not right": remember the refusal so the same conclusion is not drawn again.
  app.post('/inferences/refuse', async (req): Promise<InferencePage> => {
    const user = await ctx.requireUser(req);
    const { key } = z.object({ key: z.string().min(3).max(300) }).parse(req.body);
    const worked = await inferencesFor(db, user.id, user.name);
    const found = worked.inferred.find((i) => i.key === key);
    if (!found) throw new HttpError(404, 'not_found', 'I am not drawing that conclusion.');
    await db.insert(inferenceRejections).values({ userId: user.id, key, text: found.text }).onConflictDoNothing();
    return inferencePage(user.id, user.name);
  });

  app.post('/inferences/restore', async (req): Promise<InferencePage> => {
    const user = await ctx.requireUser(req);
    const { key } = z.object({ key: z.string().min(3).max(300) }).parse(req.body);
    await db.delete(inferenceRejections).where(and(eq(inferenceRejections.userId, user.id), eq(inferenceRejections.key, key)));
    return inferencePage(user.id, user.name);
  });

  app.get('/facts', async (req) => {
    const user = await ctx.requireUser(req);
    return toFacts(db, await activeFacts(db, user.id));
  });

  app.post('/facts', async (req) => {
    const user = await ctx.requireUser(req);
    const input = FactInput.parse(req.body);
    const text = redact(input.text);
    const subject = input.subject ?? 'You';
    const [row] = await db
      .insert(facts)
      .values({
        userId: user.id,
        text,
        subject,
        // Your explicit choice wins; otherwise the same rules as conversation apply.
        sensitivity: input.sensitivity ?? finalSensitivity(text, subject, 'normal'),
        source: 'typed',
      })
      .returning();
    await db.insert(factHistory).values({ factId: row!.id, change: 'Added by you' });
    return (await toFacts(db, [row!]))[0];
  });

  app.patch<{ Params: { id: string } }>('/facts/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const patch = FactPatch.parse(req.body);
    const before = await ownFact(user.id, req.params.id);
    if (before.deletedAt) throw new HttpError(409, 'deleted', 'That memory was deleted. Restore it first.');

    const text = patch.text !== undefined ? redact(patch.text) : before.text;
    const subject = patch.subject ?? before.subject;
    const sensitivity = patch.sensitivity ?? before.sensitivity;
    const entries: (typeof factHistory.$inferInsert)[] = [];
    if (text !== before.text) entries.push({ factId: before.id, change: 'Edited by you', previousText: before.text });
    if (subject !== before.subject) entries.push({ factId: before.id, change: `Moved from ${before.subject} to ${subject}` });
    if (sensitivity !== before.sensitivity) entries.push({ factId: before.id, change: `Re-tagged ${before.sensitivity} → ${sensitivity}` });
    if (entries.length === 0) return (await toFacts(db, [before]))[0];

    const [row] = await db.update(facts).set({ text, subject, sensitivity, updatedAt: new Date() }).where(eq(facts.id, before.id)).returning();
    await db.insert(factHistory).values(entries);
    return (await toFacts(db, [row!]))[0];
  });

  // Soft delete: she stops using it at once, and it can be restored.
  app.delete<{ Params: { id: string } }>('/facts/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const row = await ownFact(user.id, req.params.id);
    if (!row.deletedAt) {
      await db.update(facts).set({ deletedAt: new Date() }).where(eq(facts.id, row.id));
      await db.insert(factHistory).values({ factId: row.id, change: 'Deleted by you' });
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/facts/:id/restore', async (req) => {
    const user = await ctx.requireUser(req);
    const before = await ownFact(user.id, req.params.id);
    if (!before.deletedAt) return (await toFacts(db, [before]))[0];
    const [row] = await db.update(facts).set({ deletedAt: null, updatedAt: new Date() }).where(eq(facts.id, before.id)).returning();
    await db.insert(factHistory).values({ factId: before.id, change: 'Restored by you' });
    return (await toFacts(db, [row!]))[0];
  });

  app.get('/usage', async (req): Promise<UsageSummary> => {
    const user = await ctx.requireUser(req);
    const calls = await db.select().from(modelCalls).where(eq(modelCalls.userId, user.id)).orderBy(desc(modelCalls.createdAt)).limit(40);
    return {
      provider: ctx.provider?.name ?? null,
      monthSpendUsd: await monthSpendUsd(db, user.id),
      budgetUsd: env.monthlyBudgetUsd,
      calls: calls.map((c) => ({
        id: c.id,
        purpose: c.purpose,
        provider: c.provider,
        model: c.model,
        taskClass: c.taskClass,
        inputTokens: c.inputTokens,
        outputTokens: c.outputTokens,
        costUsd: c.costUsd,
        factsSent: c.factIds.length,
        privateSent: c.privateSent,
        itemsSent: c.itemsSent,
        webSearches: c.webSearches,
        webFetches: c.webFetches,
        webLog: c.webLog,
        toolLog: c.toolLog,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  });

  // Everything she holds, as one JSON file. Deleted memories are included and marked.
  app.get('/export', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const allFacts = await db.select().from(facts).where(eq(facts.userId, user.id)).orderBy(asc(facts.createdAt));
    const history = allFacts.length
      ? await db.select().from(factHistory).where(inArray(factHistory.factId, allFacts.map((f) => f.id))).orderBy(asc(factHistory.createdAt))
      : [];
    const convs = await db.select().from(conversations).where(eq(conversations.userId, user.id)).orderBy(asc(conversations.createdAt));
    const msgs = convs.length
      ? await db.select().from(messages).where(inArray(messages.conversationId, convs.map((c) => c.id))).orderBy(asc(messages.createdAt))
      : [];
    const calls = await db.select().from(modelCalls).where(eq(modelCalls.userId, user.id)).orderBy(asc(modelCalls.createdAt));
    const uploads = await db.select().from(files).where(eq(files.userId, user.id)).orderBy(asc(files.createdAt));

    reply.header('content-disposition', `attachment; filename="nefertiti-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return {
      exportedAt: new Date().toISOString(),
      owner: { name: user.name, createdAt: user.createdAt },
      facts: allFacts.map((f) => ({ ...f, userId: undefined, history: history.filter((h) => h.factId === f.id) })),
      conversations: convs.map((c) => ({ ...c, userId: undefined, messages: msgs.filter((m) => m.conversationId === c.id) })),
      modelCalls: calls.map((c) => ({ ...c, userId: undefined })),
      // The text she read from each file. The original files are downloaded one by one from the Stream.
      files: uploads.map((f) => ({ ...f, userId: undefined })),
    };
  });
}
