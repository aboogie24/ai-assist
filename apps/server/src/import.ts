import { z } from 'zod';
import { finalSensitivity, redact } from './memory.ts';

// Pure logic for taking an export file back in ("Export everything" on the Me page writes one). No database
// here. An import only ever adds: memories and conversations this server does not hold yet. It never changes or
// removes what is already here, so the same file can be imported twice without harm.

const when = z.coerce.date().refine((d) => !Number.isNaN(d.getTime()));
/** Whatever is there; each entry is checked on its own so one bad row does not refuse the whole file. */
const rows = z.array(z.unknown()).max(50_000).default([]);

/** The outline of an export. Everything else in the file (the ledger, file text) is ignored. */
export const ExportFile = z.object({
  exportedAt: z.string(),
  owner: z.object({ name: z.string() }).passthrough(),
  facts: rows,
  conversations: rows,
});
export type ExportFile = z.infer<typeof ExportFile>;

const ExportedFact = z.object({
  text: z.string().trim().min(1).max(2000),
  subject: z.string().trim().min(1).max(80).default('You'),
  sensitivity: z.enum(['normal', 'private']).optional().catch(undefined),
  source: z.string().max(40).default('typed'),
  createdAt: when,
  updatedAt: when.optional().catch(undefined),
  deletedAt: when.nullish().catch(null),
  history: z
    .array(z.object({ change: z.string().min(1).max(300), previousText: z.string().max(2000).nullish(), createdAt: when }))
    .max(200)
    .default([])
    .catch([]),
});

const ExportedMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(200_000),
  model: z.string().max(100).nullish(),
  taskClass: z.enum(['deep', 'general', 'quick']).nullish().catch(null),
  createdAt: when,
});
const ExportedConversation = z.object({
  id: z.string().max(60).optional().catch(undefined),
  title: z.string().trim().min(1).max(300),
  createdAt: when,
  updatedAt: when.optional().catch(undefined),
  messages: z.array(z.unknown()).max(20_000).default([]),
});

export interface NewFact {
  text: string;
  subject: string;
  sensitivity: 'normal' | 'private';
  source: string;
  createdAt: Date;
  updatedAt: Date;
  history: { change: string; previousText: string | null; createdAt: Date }[];
}
export interface NewConversation {
  title: string;
  createdAt: Date;
  updatedAt: Date;
  messages: { role: 'user' | 'assistant'; content: string; model: string | null; taskClass: 'deep' | 'general' | 'quick' | null; createdAt: Date }[];
}

export interface ImportPlan {
  facts: NewFact[];
  conversations: NewConversation[];
  counts: {
    memories: { add: number; private: number; alreadyHere: number; deleted: number; unreadable: number };
    conversations: { add: number; messages: number; alreadyHere: number; unreadable: number };
  };
}

/** The same memory, however it is spaced or capitalised. */
export const factKey = (f: { subject: string; text: string }) => `${f.subject.trim().toLowerCase()}|${f.text.trim().toLowerCase().replace(/\s+/g, ' ')}`;
/** The same conversation: its title and the moment it began. */
export const conversationKey = (c: { title: string; createdAt: Date }) => `${c.title.trim()}|${c.createdAt.toISOString()}`;

const KNOWN_SOURCES = new Set(['chat', 'typed', 'file', 'source']);

/**
 * Works out what an export would add to a server that already holds `here`. Memories the export marks deleted
 * stay deleted: they are not brought over. A memory this server has deleted counts as already here, so an import
 * never brings back something the owner removed.
 */
export function planImport(
  file: ExportFile,
  here: { facts: { subject: string; text: string }[]; conversations: { id: string; title: string; createdAt: Date }[] },
  opts: { conversations: boolean },
): ImportPlan {
  const plan: ImportPlan = {
    facts: [],
    conversations: [],
    counts: { memories: { add: 0, private: 0, alreadyHere: 0, deleted: 0, unreadable: 0 }, conversations: { add: 0, messages: 0, alreadyHere: 0, unreadable: 0 } },
  };

  const haveFacts = new Set(here.facts.map(factKey));
  for (const raw of file.facts) {
    const parsed = ExportedFact.safeParse(raw);
    if (!parsed.success) {
      plan.counts.memories.unreadable += 1;
      continue;
    }
    const f = parsed.data;
    if (f.deletedAt) {
      plan.counts.memories.deleted += 1;
      continue;
    }
    const text = redact(f.text).slice(0, 1000);
    const key = factKey({ subject: f.subject, text });
    if (haveFacts.has(key)) {
      plan.counts.memories.alreadyHere += 1;
      continue;
    }
    haveFacts.add(key);
    // The owner's own tag travels with the memory. A file with no tag gets the same rules as a typed memory.
    const sensitivity = f.sensitivity ?? finalSensitivity(text, f.subject, 'normal');
    plan.facts.push({
      text,
      subject: f.subject,
      sensitivity,
      source: KNOWN_SOURCES.has(f.source) ? f.source : 'typed',
      createdAt: f.createdAt,
      updatedAt: f.updatedAt ?? f.createdAt,
      history: f.history.map((h) => ({ change: h.change, previousText: h.previousText ? redact(h.previousText) : null, createdAt: h.createdAt })),
    });
    plan.counts.memories.add += 1;
    if (sensitivity === 'private') plan.counts.memories.private += 1;
  }

  if (!opts.conversations) return plan;
  const haveIds = new Set(here.conversations.map((c) => c.id));
  const haveConversations = new Set(here.conversations.map(conversationKey));
  for (const raw of file.conversations) {
    const parsed = ExportedConversation.safeParse(raw);
    if (!parsed.success) {
      plan.counts.conversations.unreadable += 1;
      continue;
    }
    const c = parsed.data;
    const key = conversationKey(c);
    if ((c.id && haveIds.has(c.id)) || haveConversations.has(key)) {
      plan.counts.conversations.alreadyHere += 1;
      continue;
    }
    haveConversations.add(key);
    const messages = c.messages.flatMap((m) => {
      const ok = ExportedMessage.safeParse(m);
      return ok.success ? [{ role: ok.data.role, content: ok.data.content, model: ok.data.model ?? null, taskClass: ok.data.taskClass ?? null, createdAt: ok.data.createdAt }] : [];
    });
    if (messages.length === 0) {
      plan.counts.conversations.unreadable += 1;
      continue;
    }
    plan.conversations.push({ title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt ?? c.createdAt, messages });
    plan.counts.conversations.add += 1;
    plan.counts.conversations.messages += messages.length;
  }
  return plan;
}
