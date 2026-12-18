import type { Action, ChatMessage, Fact, MemoryChange } from '@ai-assist/core';
import { costUsd, type TaskClass, type TaskKind, type Usage } from '@ai-assist/router';
import { and, asc, desc, eq, gte, inArray, isNull, sql as dsql } from 'drizzle-orm';
import type { Db } from './db/index.ts';
import { actions, errands, factHistory, facts, files, inferenceRejections, messages, modelCalls, routines } from './db/schema.ts';
import { toRoutine } from './routines.ts';
import { toErrand } from './errands.ts';
import { workOut } from './infer.ts';
import { finalSensitivity, normalize, redact, type Extraction } from './memory.ts';

export type FactRow = typeof facts.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export const toAction = (a: typeof actions.$inferSelect): Action => ({
  id: a.id,
  kind: a.kind,
  payload: a.payload,
  target: a.target,
  // An action left running by a crash was never finished; show it as failed rather than spinning forever.
  status: a.status,
  resultUrl: a.resultUrl?.startsWith('https://') ? a.resultUrl : null,
  error: a.error,
  result: a.result,
  standing: a.scope ? a.scopeLabel : null,
  auto: a.auto,
  allowanceId: a.allowanceId,
  createdAt: a.createdAt.toISOString(),
});

/** Converts messages to the API shape, with the names of any files attached to them. */
export async function toMessages(db: Db, userId: string, rows: MessageRow[]): Promise<ChatMessage[]> {
  const ids = [...new Set(rows.flatMap((r) => r.fileIds))];
  const named = ids.length
    ? await db.select({ id: files.id, name: files.name }).from(files).where(and(eq(files.userId, userId), inArray(files.id, ids)))
    : [];
  const names = new Map(named.map((f) => [f.id, f.name]));
  const proposed = rows.length ? await db.select().from(actions).where(inArray(actions.messageId, rows.map((r) => r.id))).orderBy(asc(actions.createdAt)) : [];
  const sent = new Map((rows.length ? await db.select().from(errands).where(inArray(errands.messageId, rows.map((r) => r.id))) : []).map((e) => [e.messageId, toErrand(e)]));
  // The routine a reply offered, saved or not; one deleted since simply drops off the message.
  const kept = new Map((rows.length ? await db.select().from(routines).where(and(inArray(routines.messageId, rows.map((r) => r.id)), eq(routines.userId, userId))) : []).map((r) => [r.messageId, toRoutine(r)]));
  return rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    model: m.model,
    taskClass: m.taskClass,
    steppedFrom: m.steppedFrom,
    withheldPrivate: m.withheldPrivate,
    withheldTopics: m.withheldTopics,
    // A file deleted since then simply drops off the message.
    files: m.fileIds.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })),
    actions: proposed.filter((a) => a.messageId === m.id).map(toAction),
    web: m.web ?? null,
    webWanted: m.webWanted,
    errand: sent.get(m.id) ?? null,
    routine: kept.get(m.id) ?? null,
    createdAt: m.createdAt.toISOString(),
  }));
}

/** Attaches each fact's change history and converts to the API shape. */
export async function toFacts(db: Db, rows: FactRow[]): Promise<Fact[]> {
  if (rows.length === 0) return [];
  const history = await db
    .select()
    .from(factHistory)
    .where(inArray(factHistory.factId, rows.map((r) => r.id)))
    .orderBy(desc(factHistory.createdAt));
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    subject: r.subject,
    sensitivity: r.sensitivity,
    source: r.source,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    history: history
      .filter((h) => h.factId === r.id)
      .map((h) => ({ id: h.id, change: h.change, previousText: h.previousText, createdAt: h.createdAt.toISOString() })),
  }));
}

export function activeFacts(db: Db, userId: string): Promise<FactRow[]> {
  return db
    .select()
    .from(facts)
    .where(and(eq(facts.userId, userId), isNull(facts.deletedAt)))
    .orderBy(desc(facts.updatedAt));
}

export async function monthSpendUsd(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ total: dsql<number>`coalesce(sum(${modelCalls.costUsd}), 0)` })
    .from(modelCalls)
    .where(and(eq(modelCalls.userId, userId), gte(modelCalls.createdAt, dsql`date_trunc('month', now())`)));
  return Number(row?.total ?? 0);
}

export async function logCall(
  db: Db,
  call: {
    userId: string;
    purpose: 'chat' | 'classify' | 'extract' | 'entities' | 'nudge' | 'tidy' | 'learn' | 'embed';
    provider: string;
    model: string;
    taskClass: TaskClass | null;
    /** The kind of work a chat call was routed as. */
    kind?: TaskKind;
    usage: Usage;
    factIds?: string[];
    privateSent?: number;
    itemsSent?: number;
    web?: { searches: number; fetches: number; queries: string[]; fetched: string[] };
    tools?: { server: string; tool: string; ran: boolean }[];
  },
): Promise<number> {
  const cost = costUsd(call.model, call.usage);
  await db.insert(modelCalls).values({
    userId: call.userId,
    purpose: call.purpose,
    provider: call.provider,
    model: call.model,
    taskClass: call.taskClass,
    kind: call.kind ?? null,
    inputTokens: call.usage.inputTokens,
    outputTokens: call.usage.outputTokens,
    costUsd: cost,
    factIds: call.factIds ?? [],
    privateSent: call.privateSent ?? 0,
    itemsSent: call.itemsSent ?? 0,
    webSearches: call.web?.searches ?? 0,
    webFetches: call.web?.fetches ?? 0,
    webLog: call.web ? [...call.web.queries.map((text) => ({ kind: 'search' as const, text: text.slice(0, 500) })), ...call.web.fetched.map((text) => ({ kind: 'fetch' as const, text: text.slice(0, 500) }))] : [],
    toolLog: call.tools ?? [],
  });
  return cost;
}

/**
 * Applies what the extractor proposed. The extractor only ever saw `visible` facts,
 * so updates and forgets are accepted only for those ids.
 */
export async function applyExtraction(
  db: Db,
  input: { userId: string; sourceMessageId: string | null; changes: Extraction['changes']; visible: FactRow[]; all: FactRow[]; forcePrivate?: boolean },
): Promise<MemoryChange[]> {
  const known = new Set(input.all.map((f) => normalize(f.text)));
  const visible = new Map(input.visible.map((f) => [f.id, f]));
  const applied: { action: MemoryChange['action']; row: FactRow }[] = [];

  for (const change of input.changes.slice(0, 10)) {
    const text = redact(change.text).trim().slice(0, 1000);
    const subject = change.subject.trim().slice(0, 80) || 'You';

    if (change.action === 'add') {
      if (!text || known.has(normalize(text))) continue;
      known.add(normalize(text));
      const [row] = await db
        .insert(facts)
        .values({
          userId: input.userId,
          text,
          subject,
          sensitivity: finalSensitivity(text, subject, input.forcePrivate ? 'private' : change.sensitivity),
          source: 'chat',
          sourceMessageId: input.sourceMessageId,
        })
        .returning();
      await db.insert(factHistory).values({ factId: row!.id, change: 'Learned in conversation' });
      applied.push({ action: 'add', row: row! });
      continue;
    }

    const target = change.targetId ? visible.get(change.targetId) : undefined;
    if (!target) continue;

    if (change.action === 'update') {
      if (!text || normalize(text) === normalize(target.text)) continue;
      const [row] = await db
        .update(facts)
        .set({ text, sensitivity: finalSensitivity(text, target.subject, input.forcePrivate ? 'private' : target.sensitivity), updatedAt: new Date() })
        .where(eq(facts.id, target.id))
        .returning();
      await db.insert(factHistory).values({ factId: target.id, change: 'Corrected in conversation', previousText: target.text });
      applied.push({ action: 'update', row: row! });
    } else {
      const [row] = await db.update(facts).set({ deletedAt: new Date() }).where(eq(facts.id, target.id)).returning();
      await db.insert(factHistory).values({ factId: target.id, change: 'Forgotten at your request' });
      visible.delete(target.id);
      applied.push({ action: 'forget', row: row! });
    }
  }

  const dto = await toFacts(db, applied.map((a) => a.row));
  return applied.map((a, i) => ({ action: a.action, fact: dto[i]! }));
}

/**
 * Everything that follows from the owner's memories, minus what they have said is wrong. Worked out fresh each
 * time, on this server, from every memory including private ones; nothing is sent anywhere to do it.
 */
export async function inferencesFor(db: Db, userId: string, ownerName: string, known?: FactRow[]) {
  const all = known ?? (await activeFacts(db, userId));
  const refused = await db.select({ key: inferenceRejections.key, text: inferenceRejections.text }).from(inferenceRejections).where(eq(inferenceRejections.userId, userId));
  return { ...workOut(all, ownerName, new Set(refused.map((r) => r.key))), refused };
}
