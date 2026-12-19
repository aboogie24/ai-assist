import { z } from 'zod';

// Shared contract between the server, the web app and the mobile app.

export const PASSWORD_MIN = 10;
export const SESSION_COOKIE = 'nef_session';

export const SetupInput = z.object({
  name: z.string().trim().min(1).max(80),
  password: z.string().min(PASSWORD_MIN).max(200),
  /** Needed only when the server was started with a setup code (SETUP_TOKEN), so a stranger cannot claim a fresh server. */
  token: z.string().max(200).optional(),
});
export type SetupInput = z.infer<typeof SetupInput>;

export const LoginInput = z.object({ password: z.string().min(1).max(200) });
export type LoginInput = z.infer<typeof LoginInput>;

export const User = z.object({ id: z.string(), name: z.string(), createdAt: z.string() });
export type User = z.infer<typeof User>;

export const Session = z.object({ user: User, token: z.string() });
export type Session = z.infer<typeof Session>;

export const AuthStatus = z.object({ setupRequired: z.boolean(), /** True when claiming this server needs the setup code. */ setupCode: z.boolean().default(false) });
export type AuthStatus = z.infer<typeof AuthStatus>;

export const Health = z.object({
  ok: z.boolean(),
  db: z.boolean(),
  version: z.string(),
  time: z.string(),
});
export type Health = z.infer<typeof Health>;

// ---------- Phase 1: conversation, memory, usage ----------

export const TaskClass = z.enum(['deep', 'general', 'quick']);
export type TaskClass = z.infer<typeof TaskClass>;

export const Sensitivity = z.enum(['normal', 'private']);
export type Sensitivity = z.infer<typeof Sensitivity>;

export const FactHistory = z.object({
  id: z.string(),
  change: z.string(),
  previousText: z.string().nullable(),
  createdAt: z.string(),
});
export type FactHistory = z.infer<typeof FactHistory>;

export const Fact = z.object({
  id: z.string(),
  text: z.string(),
  /** Who or what the fact is about: "You", a person, a project. */
  subject: z.string(),
  sensitivity: Sensitivity,
  /** Where it came from: "chat" (she picked it up) or "typed" (you added it by hand). */
  source: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  history: z.array(FactHistory),
});
export type Fact = z.infer<typeof Fact>;

/** What an import of an export file would add (applied: false) or did add (applied: true). It only ever adds. */
export const ImportSummary = z.object({
  applied: z.boolean(),
  /** When the file was exported, and whose it says it is. */
  exportedAt: z.string(),
  from: z.string(),
  memories: z.object({
    add: z.number(),
    /** How many of the added ones are private. */
    private: z.number(),
    alreadyHere: z.number(),
    /** Deleted in the export; they stay deleted. */
    deleted: z.number(),
    unreadable: z.number(),
  }),
  conversations: z.object({ add: z.number(), messages: z.number(), alreadyHere: z.number(), unreadable: z.number() }),
});
export type ImportSummary = z.infer<typeof ImportSummary>;

export const TidySuggestion = z.object({
  id: z.string(),
  /** "merge": they say the same thing. "condense": old ones said in fewer words. "conflict": they cannot both be true. */
  /** "learn": a new memory found in a file or a connected source, with no existing memories in its set. */
  kind: z.enum(['merge', 'condense', 'conflict', 'learn']),
  /** The one memory that would replace them, or the new one. Empty for a conflict. */
  text: z.string(),
  /** "rule": the same words, matched on the server. "model": a model read them (normal memories only). */
  foundBy: z.enum(['rule', 'model']),
  status: z.enum(['open', 'accepted']),
  facts: z.array(z.object({ id: z.string(), text: z.string(), subject: z.string(), sensitivity: Sensitivity, updatedAt: z.string() })),
  /** For "learn": who the new memory is about and how it would be tagged. */
  subject: z.string().default('You'),
  sensitivity: Sensitivity.default('normal'),
  /** For "learn": where it was found, and the words in it that the memory rests on. */
  source: z.object({ kind: z.enum(['file', 'note', 'card', 'event', 'email']), id: z.string(), title: z.string(), from: z.string() }).nullable().default(null),
  quote: z.string().default(''),
});
export type TidySuggestion = z.infer<typeof TidySuggestion>;

export const TidyPage = z.object({
  suggestions: z.array(TidySuggestion),
  /** Accepted in the last day, so each can still be undone. */
  recent: z.array(TidySuggestion),
  /** The local day memory was last looked over, or null if never. */
  lastRun: z.string().nullable(),
});
export type TidyPage = z.infer<typeof TidyPage>;

export const FactInput = z.object({
  text: z.string().trim().min(1).max(1000),
  subject: z.string().trim().min(1).max(80).optional(),
  sensitivity: Sensitivity.optional(),
});
export type FactInput = z.infer<typeof FactInput>;

export const FactPatch = z.object({
  text: z.string().trim().min(1).max(1000).optional(),
  subject: z.string().trim().min(1).max(80).optional(),
  sensitivity: Sensitivity.optional(),
});
export type FactPatch = z.infer<typeof FactPatch>;

export const ChatInput = z
  .object({
    conversationId: z.string().uuid().optional(),
    text: z.string().trim().min(1).max(20000).optional(),
    /** "auto" lets the quick model pick; anything else forces that class. */
    taskClass: z.enum(['auto', 'deep', 'general', 'quick']).optional(),
    /** Your approval, for this one answer, to send relevant private memories to the cloud model. */
    allowPrivate: z.boolean().optional(),
    /** Regenerate this assistant message instead of sending a new one. */
    retryOf: z.string().uuid().optional(),
    /** Uploaded files to read alongside this message. */
    fileIds: z.array(z.string().uuid()).max(5).optional(),
    /** Ask for a brief: she is given what is due soon and what changed lately in the connected sources. */
    brief: z.boolean().optional(),
    /** Ask for a review of the last week: what it was about, what is slipping, what to put first. */
    review: z.boolean().optional(),
    /** Scope this message to one entity on the Atlas: what mentions it comes first. */
    entityId: z.union([z.string().uuid(), z.literal('me')]).optional(),
    /** The time zone of the device sending this, so "tomorrow at 3" means the owner's 3. */
    timezone: z.string().max(64).optional(),
    /** The web for this one message: true to use it, false to stay off it. Left out, she decides. Ignored unless web access is on under Me. */
    web: z.boolean().optional(),
    /** The question was spoken: read the reply aloud as it is written, a sentence or two at a time. */
    speak: z.boolean().optional(),
    /** Answer now, even if this looks big enough to offer as an errand. */
    direct: z.boolean().optional(),
    /** Set by the server's own errand runner; ignored from anyone else. */
    errand: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.text) !== Boolean(v.retryOf), { message: 'Send either text or retryOf.' });
export type ChatInput = z.infer<typeof ChatInput>;

export const FileRef = z.object({ id: z.string(), name: z.string() });
export type FileRef = z.infer<typeof FileRef>;

export const FileInfo = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  /** How many characters of text she could read from it. 0 means it is stored but she cannot read it yet. */
  textChars: z.number(),
  createdAt: z.string(),
});
export type FileInfo = z.infer<typeof FileInfo>;

/** Something she proposed to do outside the app. Nothing happens until the owner confirms it. */
export const ActionKind = z.enum(['create_event', 'update_event', 'create_card', 'update_card', 'draft_email', 'send_email', 'update_email', 'use_tool', 'save_skill']);
export type ActionKind = z.infer<typeof ActionKind>;

export const Action = z.object({
  id: z.string(),
  // The server never sends 'unknown'. It is what an app shows for a kind that was added after the app was loaded,
  // so a page left open across an update keeps the rest of the reply and asks to be reloaded instead of dropping it.
  kind: ActionKind.or(z.literal('unknown')).catch('unknown'),
  /** The fields of the action, exactly as they will be used. Shown to the owner before they confirm. */
  payload: z.record(z.string(), z.unknown()),
  /** Where it will go, in words: "Work › Doing", "Your Google Calendar". */
  target: z.string(),
  status: z.enum(['proposed', 'running', 'done', 'cancelled', 'failed']),
  /** After it is done: a link to what was made, when the service gives one. */
  resultUrl: z.string().nullable(),
  error: z.string().nullable(),
  /** What an outside tool answered when it ran. */
  result: z.string().nullable().default(null),
  /** What "stop asking" would cover, in words: "Add cards to Home › To do". Null when this must always be asked. */
  standing: z.string().nullable().default(null),
  /** True when she did it without a card, under a standing permission. */
  auto: z.boolean().default(false),
  /** The standing permission it ran under or created, while that still exists. */
  allowanceId: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type Action = z.infer<typeof Action>;

/** A standing permission: one narrow kind of change she may make without asking first. */
export const Allowance = z.object({
  id: z.string(),
  kind: z.string(),
  /** What it covers, in words: "Add cards to Home › To do". */
  label: z.string(),
  uses: z.number(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  /** When it lapses if it is not used again. */
  lapsesAt: z.string(),
});
export type Allowance = z.infer<typeof Allowance>;
/** At most this many; one unused for `idleDays` lapses; at most `perReply` changes without asking in one reply. */
export const ALLOWANCE_LIMITS = { count: 30, idleDays: 90, perReply: 5 } as const;

/** What a reply took from the web. */
export const WebUse = z.object({
  searches: z.number(),
  fetches: z.number(),
  sources: z.array(z.object({ url: z.string(), title: z.string() })),
});
export type WebUse = z.infer<typeof WebUse>;

/**
 * An errand: something she works on in the background over many steps, while the owner does something else.
 * It hangs on the reply that offered or started it; the finished result is a later reply of its own.
 */
export const ErrandStatus = z.enum(['offered', 'queued', 'running', 'done', 'failed', 'stopped']);
export type ErrandStatus = z.infer<typeof ErrandStatus>;
/** `starts`: how many times one is started before it is given up on, counting the first; a restart of the server uses one. */
export const ERRAND_LIMITS = { text: 4000, waiting: 3, steps: 60, starts: 2, files: 5 } as const;
/** What the reply says when she offers one, and once one has started. Fixed words: no model writes these. */
export const ERRAND_OFFER_TEXT = 'That needs a fair bit of looking into. I can work on it in the background and tell you when it is done, or answer now with what a quick look gives me.';
/** Shown while a reply is being handed to a stronger model. */
export const STEP_UP_TEXT = 'Thinking harder about this';
/** The class a reply ran on, for the small line under it: " · deep", or " · deep · stepped up from general". */
export function classLabel(taskClass: string | null | undefined, steppedFrom?: string | null): string {
  if (!taskClass) return '';
  return ` · ${taskClass}${steppedFrom ? ` · stepped up from ${steppedFrom}` : ''}`;
}
export const ERRAND_STARTED_TEXT = 'I am working on this in the background. I will tell you when it is done.';
export const Errand = z.object({
  id: z.string(),
  conversationId: z.string(),
  /** The reply its card is shown on. */
  messageId: z.string(),
  status: ErrandStatus,
  /** Whether it reads the web (and so sees nothing private). Null until it starts and that is settled. */
  web: z.boolean().nullable(),
  /** What she has done so far, oldest first: "Searched: roof repair reviews". */
  steps: z.array(z.object({ at: z.string(), text: z.string() })).default([]),
  /** Why it failed, in words for the owner. */
  problem: z.string().nullable(),
  /** The reply that holds the finished result. */
  resultMessageId: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** The most minutes it may run. */
  maxMinutes: z.number(),
  /** The routine it is a run of, or that now repeats it. */
  routineId: z.string().nullable().default(null),
});
export type Errand = z.infer<typeof Errand>;
export const ErrandInput = z.object({
  text: z.string().trim().min(1).max(ERRAND_LIMITS.text),
  conversationId: z.string().uuid().optional(),
  /** The web for this errand: true to use it, false to stay off it. Left out, she decides. */
  web: z.boolean().optional(),
  /** Files already uploaded, to go with the request. */
  fileIds: z.array(z.string().uuid()).max(ERRAND_LIMITS.files).optional(),
});
export type ErrandInput = z.infer<typeof ErrandInput>;
/** What starting an errand by hand answers with: the two new messages, the second carrying the errand. */
export const ErrandStarted = z.object({ conversationId: z.string(), userMessage: z.lazy(() => ChatMessage), message: z.lazy(() => ChatMessage) });
export type ErrandStarted = { conversationId: string; userMessage: ChatMessage; message: ChatMessage };

/**
 * A routine: something she does again and again at a set time, without being asked each time. Each run is an
 * errand, with an errand's limits; the results collect in the routine's own conversation.
 */
export const RoutineCadence = z.enum(['daily', 'weekdays', 'weekly']);
export type RoutineCadence = z.infer<typeof RoutineCadence>;
export const ROUTINE_LIMITS = { text: 2000, count: 10 } as const;
/** What the reply says when she offers one, and once it is saved. Fixed words: no model writes these. */
export const ROUTINE_OFFER_TEXT = 'I can do that on a schedule. Nothing is saved until you say so.';
export const ROUTINE_SAVED_TEXT = 'Saved as a routine. You can pause or change it with your other routines.';
const TimeOfDay = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const Routine = z.object({
  id: z.string(),
  /** What she does each time, in the owner's words. */
  text: z.string(),
  cadence: RoutineCadence,
  /** For a weekly one: 0 is Sunday. */
  weekday: z.number().int().min(0).max(6).nullable(),
  /** "HH:MM" where the owner is. */
  at: z.string(),
  /** True reads the web, false works with the owner's own things; null leaves it to her each time. */
  web: z.boolean().nullable(),
  /** Offered on a reply and not yet saved, or saved. */
  status: z.enum(['offered', 'saved']),
  enabled: z.boolean(),
  /** Where its results collect, once it has run. */
  conversationId: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  /** Why the last run did not happen, in words for the owner. */
  problem: z.string().nullable(),
  createdAt: z.string(),
});
export type Routine = z.infer<typeof Routine>;
export const RoutineInput = z.object({
  text: z.string().trim().min(1).max(ROUTINE_LIMITS.text).optional(),
  /** Repeat this finished errand: what was asked, and whether it read the web, are taken from it. */
  fromErrand: z.string().uuid().optional(),
  cadence: RoutineCadence,
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  at: TimeOfDay,
  web: z.boolean().nullable().optional(),
});
export type RoutineInput = z.infer<typeof RoutineInput>;
export const RoutinePatch = z.object({
  text: z.string().trim().min(1).max(ROUTINE_LIMITS.text).optional(),
  cadence: RoutineCadence.optional(),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  at: TimeOfDay.optional(),
  web: z.boolean().nullable().optional(),
  enabled: z.boolean().optional(),
});
export type RoutinePatch = z.infer<typeof RoutinePatch>;

const ROUTINE_DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
/** "Weekdays at 8:00", for a card or a list. */
export function routineWhen(r: { cadence: RoutineCadence; weekday: number | null; at: string }): string {
  const day = r.cadence === 'daily' ? 'Every day' : r.cadence === 'weekdays' ? 'Weekdays' : (ROUTINE_DAYS[r.weekday ?? 1] ?? 'Weekly');
  return `${day} at ${Number(r.at.slice(0, 2))}:${r.at.slice(3, 5)}`;
}
/** "searches the web", "works with your things", or neither when she decides each time. */
export const routineKind = (web: boolean | null): string => (web === true ? 'searches the web' : web === false ? 'works with your things' : 'web or your things, as it needs');

export const ChatMessage = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  model: z.string().nullable(),
  taskClass: TaskClass.nullable(),
  /** The class this reply started on, when it was handed to a stronger model part-way. */
  steppedFrom: TaskClass.nullable().default(null),
  /** How many relevant private memories were held back from this answer. */
  withheldPrivate: z.number(),
  /** The people and topics the held-back ones name, most-named first. Each can be allowed for good. */
  withheldTopics: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  files: z.array(FileRef).default([]),
  /** Actions this reply proposed. */
  actions: z.array(Action).default([]),
  /** Set when this reply searched the web or read a page. */
  web: WebUse.nullable().default(null),
  /** She answered without the web and said this one needed it: offer to search the same question. */
  webWanted: z.boolean().default(false),
  /** The errand this reply offered or started, if any. */
  errand: Errand.nullable().default(null),
  /** The routine this reply offered, if any. */
  routine: Routine.nullable().default(null),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const Conversation = z.object({ id: z.string(), title: z.string(), updatedAt: z.string() });
export type Conversation = z.infer<typeof Conversation>;

export const MemoryChange = z.object({ action: z.enum(['add', 'update', 'forget']), fact: Fact });
export type MemoryChange = z.infer<typeof MemoryChange>;

/** Events on the POST /chat stream (server-sent events, one JSON object per `data:` line). */
export const ChatEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('meta'),
    conversationId: z.string(),
    userMessageId: z.string().nullable(),
    taskClass: TaskClass,
    model: z.string(),
    withheldPrivate: z.number(),
    withheldTopics: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
    notice: z.string().nullable(),
    /** True when this reply is allowed to use the web. */
    web: z.boolean().default(false),
  }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  /** The reply is being handed to a stronger model part-way: what answers from here on. */
  z.object({ type: z.literal('stepup'), taskClass: TaskClass, model: z.string() }),
  /** A search or a page read is starting. `text` is the query or the address. */
  z.object({ type: z.literal('web'), kind: z.enum(['search', 'fetch']), text: z.string() }),
  /** She called an outside tool. `asks`: it was not run, only put to the owner. */
  z.object({ type: z.literal('tool'), server: z.string(), tool: z.string(), asks: z.boolean() }),
  /** The next stretch of the reply is being turned into speech. Play them in `seq` order from `speechUrl(id)`. */
  z.object({ type: z.literal('speech'), seq: z.number(), id: z.string() }),
  z.object({ type: z.literal('done'), message: ChatMessage, costUsd: z.number() }),
  z.object({ type: z.literal('memory'), changes: z.array(MemoryChange) }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type ChatEvent = z.infer<typeof ChatEvent>;

// ---------- Phase 2: the Stream ----------

/** One moment on the timeline. `at` is when it happened. */
export const StreamItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), id: z.string(), at: z.string(), conversationId: z.string(), message: ChatMessage }),
  z.object({
    kind: z.literal('memory'),
    id: z.string(),
    at: z.string(),
    /** What happened, in words: "Learned in conversation", "Edited by you", ... */
    change: z.string(),
    factId: z.string(),
    text: z.string(),
    subject: z.string(),
    sensitivity: Sensitivity,
    previousText: z.string().nullable(),
  }),
  z.object({ kind: z.literal('file'), id: z.string(), at: z.string(), file: FileInfo }),
]);
export type StreamItem = z.infer<typeof StreamItem>;

export const StreamPage = z.object({ items: z.array(StreamItem), hasMore: z.boolean() });
export type StreamPage = z.infer<typeof StreamPage>;

export const ModelCall = z.object({
  id: z.string(),
  purpose: z.string(),
  provider: z.string(),
  model: z.string(),
  taskClass: TaskClass.nullable(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  costUsd: z.number(),
  factsSent: z.number(),
  privateSent: z.number(),
  /** Notes and cards from connected sources sent with the call. */
  itemsSent: z.number().default(0),
  webSearches: z.number().default(0),
  webFetches: z.number().default(0),
  /** Every search query and every address read during the call, in order. */
  webLog: z.array(z.object({ kind: z.enum(['search', 'fetch']), text: z.string() })).default([]),
  /** Every outside tool she called, in order. `ran` is false for one that only became a card. */
  toolLog: z.array(z.object({ server: z.string(), tool: z.string(), ran: z.boolean() })).default([]),
  createdAt: z.string(),
});
export type ModelCall = z.infer<typeof ModelCall>;

/** Me → Connections: whether she may use the web. */
/** Me → Models: which model answers what. */
export const ModelEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type ModelEffort = z.infer<typeof ModelEffort>;
export const ModelChoice = z.object({ model: z.string(), effort: ModelEffort });
export type ModelChoice = z.infer<typeof ModelChoice>;
const ModelRow = z.object({ deep: ModelChoice.optional(), general: ModelChoice.optional(), quick: ModelChoice.optional() });
/** The kinds of work that can have a model of their own. Anything else uses the class's model. */
export const MODEL_KINDS = ['private', 'pictures', 'code', 'writing'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
export const ModelChoices = z.object({
  classes: ModelRow.default({}),
  kinds: z.object({ private: ModelRow.optional(), pictures: ModelRow.optional(), code: ModelRow.optional(), writing: ModelRow.optional() }).default({}),
});
export type ModelChoices = z.infer<typeof ModelChoices>;
export const ModelSettings = z.object({
  /** The models that can be chosen, with the price per million tokens the ledger uses. */
  available: z.array(z.object({ id: z.string(), input: z.number(), output: z.number(), /** Runs on the owner's own hardware: nothing leaves and nothing is charged. */ local: z.boolean().optional() })),
  /** What the server's own settings give, before any choice made here. */
  server: z.object({ classes: z.object({ deep: ModelChoice, general: ModelChoice, quick: ModelChoice }), kinds: ModelChoices.shape.kinds }),
  /** What the owner chose here. A cell left out follows the server's settings. */
  chosen: ModelChoices,
});
export type ModelSettings = z.infer<typeof ModelSettings>;

/** "claude-opus-5-5" as "Opus 5.5", a local model as "name (local)". A name in another shape is shown as it is. */
export function modelLabel(id: string): string {
  if (id.startsWith('ollama/')) return `${id.slice(7)} (local)`;
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  return m ? `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace(/-/g, '.')}` : id;
}
/** Whose model it is, in words, for grouping a list of models. */
export function modelVendor(id: string): string {
  if (id.startsWith('ollama/')) return 'On your server';
  if (id.startsWith('claude-')) return 'Anthropic';
  if (/^(gpt-|chatgpt-|o\d)/.test(id)) return 'OpenAI';
  if (id.startsWith('gemini-')) return 'Google';
  return 'Other';
}
/** What a model costs per million tokens, in a few words. */
export function modelPrice(m: { input: number; output: number; local?: boolean }): string {
  const usd = (n: number) => `$${n < 1 ? n.toFixed(2) : String(n)}`;
  return m.local ? 'on your own server, no charge' : m.input || m.output ? `${usd(m.input)} in, ${usd(m.output)} out` : 'price not known';
}

export const WebSettings = z.object({
  enabled: z.boolean(),
  /** False when no model is connected, so there is nothing to search with. */
  available: z.boolean(),
  /** The most searches, and separately pages read, in one reply. */
  maxUses: z.number(),
  blockedDomains: z.array(z.string()),
});
export type WebSettings = z.infer<typeof WebSettings>;

/** Me → Connections: one tool of an MCP server, and what she may do with it. */
export const McpToolInfo = z.object({
  name: z.string(),
  description: z.string(),
  /** The server says it only reads. Only such a tool can be set to "read". */
  readOnly: z.boolean(),
  destructive: z.boolean(),
  level: z.enum(['off', 'read', 'ask']),
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;
export const McpServerInfo = z.object({
  name: z.string(),
  /** Where it is, without the path. */
  host: z.string(),
  hasToken: z.boolean(),
  /** The owner says it runs on their own machines. */
  trusted: z.boolean(),
  /** The owner says what it returns is private: replies that use it are not mined for memories. */
  private: z.boolean(),
  /** The owner added it from the app, so it can be changed or removed there. False for one named in the server's settings. */
  added: z.boolean(),
  /** Why its tools could not be listed, when they could not. */
  problem: z.string().nullable(),
  tools: z.array(McpToolInfo),
});
export type McpServerInfo = z.infer<typeof McpServerInfo>;
export const McpPage = z.object({ servers: z.array(McpServerInfo), maxCalls: z.number() });
export type McpPage = z.infer<typeof McpPage>;
/** `url` and `token` only for a server added from the app. A token of null takes the stored one away; leaving it out keeps it. */
export type McpPatch = { trusted?: boolean; private?: boolean; tools?: Record<string, 'off' | 'read' | 'ask'>; url?: string; token?: string | null };
/** A server the owner adds from the app. The token is stored encrypted and never sent back. */
export type McpAdd = { name: string; url: string; token?: string };

// Tasks: her own list of things the owner wants done or to be reminded of.
export const TASK_LIMITS = { open: 500, text: 500 } as const;
export const TaskRepeat = z.enum(['none', 'daily', 'weekly', 'monthly']);
export type TaskRepeat = z.infer<typeof TaskRepeat>;
export const Task = z.object({
  id: z.string(),
  text: z.string(),
  sensitivity: z.enum(['normal', 'private']),
  /** When it is due, as an instant. Null: no date. */
  dueAt: z.string().nullable(),
  /** True when it is due on a day rather than at a time. */
  allDay: z.boolean(),
  /** When she will bring it up. Null: she will not, though it stays on the list. */
  remindAt: z.string().nullable(),
  repeat: TaskRepeat,
  state: z.enum(['open', 'done', 'dropped']),
  /** Put off until then: nothing is raised before it. */
  snoozedUntil: z.string().nullable(),
  /** Where it came from: said in a conversation, or added by hand. */
  source: z.enum(['chat', 'hand']),
  /** When it was last finished. A repeating task stays open and moves to its next time. */
  doneAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof Task>;
export const TasksPage = z.object({ tasks: z.array(Task), limits: z.object({ open: z.number(), text: z.number() }) });
export type TasksPage = z.infer<typeof TasksPage>;
// ----- her own board: boards, each a row of lists, each a column of cards -----
export const BOARD_LIMITS = { boards: 20, lists: 12, cards: 500, name: 60, title: 200, notes: 4000, checklist: 30, checkItem: 200 } as const;
export const CheckItem = z.object({ text: z.string().trim().min(1).max(BOARD_LIMITS.checkItem), done: z.boolean() });
export type CheckItem = z.infer<typeof CheckItem>;
export const BoardCard = z.object({
  id: z.string(),
  listId: z.string(),
  title: z.string(),
  notes: z.string(),
  checklist: z.array(CheckItem),
  sensitivity: z.enum(['normal', 'private']),
  dueAt: z.string().nullable(),
  allDay: z.boolean(),
  /** Who made it: the owner by hand, or she did in a conversation. */
  source: z.enum(['hand', 'chat']),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BoardCard = z.infer<typeof BoardCard>;
export const BoardList = z.object({
  id: z.string(),
  name: z.string(),
  /** Cards on this list count as finished. */
  done: z.boolean(),
  /** In order, top first. */
  cards: z.array(BoardCard),
});
export type BoardList = z.infer<typeof BoardList>;
export const Board = z.object({ id: z.string(), name: z.string(), lists: z.array(BoardList), /** Cards put away, newest first. */ archived: z.array(BoardCard) });
export type Board = z.infer<typeof Board>;
export const BoardsPage = z.object({ boards: z.array(Board), limits: z.object({ boards: z.number(), lists: z.number(), cards: z.number(), name: z.number(), title: z.number(), notes: z.number(), checklist: z.number(), checkItem: z.number() }) });
export type BoardsPage = z.infer<typeof BoardsPage>;
const BoardName = z.string().trim().min(1).max(BOARD_LIMITS.name);
export const BoardInput = z.object({ name: BoardName, /** List names, left to right. Left out: To do, Doing, Done. */ lists: z.array(BoardName).min(1).max(BOARD_LIMITS.lists).optional() });
export type BoardInput = z.infer<typeof BoardInput>;
export const BoardPatch = z.object({ name: BoardName.optional(), /** Its new place among the boards, from 0. */ position: z.number().int().min(0).optional() });
export type BoardPatch = z.infer<typeof BoardPatch>;
export const BoardListInput = z.object({ name: BoardName, done: z.boolean().optional() });
export type BoardListInput = z.infer<typeof BoardListInput>;
export const BoardListPatch = z.object({ name: BoardName.optional(), done: z.boolean().optional(), position: z.number().int().min(0).optional() });
export type BoardListPatch = z.infer<typeof BoardListPatch>;
/** `dueAt` is an instant (ISO, with an offset or Z). */
export const BoardCardInput = z.object({
  listId: z.string().uuid(),
  title: z.string().trim().min(1).max(BOARD_LIMITS.title),
  notes: z.string().max(BOARD_LIMITS.notes).optional(),
  checklist: z.array(CheckItem).max(BOARD_LIMITS.checklist).optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  allDay: z.boolean().optional(),
  private: z.boolean().optional(),
});
export type BoardCardInput = z.infer<typeof BoardCardInput>;
export const BoardCardPatch = z.object({
  title: z.string().trim().min(1).max(BOARD_LIMITS.title).optional(),
  notes: z.string().max(BOARD_LIMITS.notes).optional(),
  checklist: z.array(CheckItem).max(BOARD_LIMITS.checklist).optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  allDay: z.boolean().optional(),
  private: z.boolean().optional(),
  /** Move it: to this list (on any of the owner's boards), and to this place in it from 0. Position left out: the bottom. */
  listId: z.string().uuid().optional(),
  position: z.number().int().min(0).optional(),
  /** True puts it away; false brings it back to the bottom of its list. */
  archived: z.boolean().optional(),
});
export type BoardCardPatch = z.infer<typeof BoardCardPatch>;

/** Times are instants (ISO, with an offset or Z). */
export const TaskInput = z.object({
  text: z.string().trim().min(1).max(TASK_LIMITS.text),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  allDay: z.boolean().optional(),
  remindAt: z.string().datetime({ offset: true }).nullable().optional(),
  repeat: TaskRepeat.optional(),
  private: z.boolean().optional(),
});
export type TaskInput = z.infer<typeof TaskInput>;
export const TaskPatch = TaskInput.partial().extend({
  state: z.enum(['open', 'done', 'dropped']).optional(),
  snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
});
export type TaskPatch = z.infer<typeof TaskPatch>;

/**
 * Me → Skills: instructions the owner writes for one kind of request ("plan a trip", "weekly review"). Only each
 * skill's name and its "when to use" line go with every message; she loads the full text when a message needs it.
 */
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SKILL_LIMITS = { count: 30, description: 300, body: 8000 } as const;
export const Skill = z.object({
  id: z.string(),
  /** Lower-case letters, digits and dashes. Typing "/name" at the start of a message uses the skill outright. */
  name: z.string(),
  /** When she should reach for it. This line is what she sees before loading. */
  description: z.string(),
  /** The instructions themselves. */
  body: z.string(),
  enabled: z.boolean(),
  updatedAt: z.string(),
});
export type Skill = z.infer<typeof Skill>;
export const SkillInput = z.object({
  name: z.string().trim().toLowerCase().regex(SKILL_NAME, 'A name is lower-case letters, digits and dashes, up to 40.'),
  description: z.string().trim().min(1).max(SKILL_LIMITS.description),
  body: z.string().trim().min(1).max(SKILL_LIMITS.body),
  enabled: z.boolean().default(true),
});
export type SkillInput = z.input<typeof SkillInput>;
export const SkillsPage = z.object({ skills: z.array(Skill), limits: z.object({ count: z.number(), description: z.number(), body: z.number() }) });
export type SkillsPage = z.infer<typeof SkillsPage>;

/** What an import did, by skill name. */
export const SkillsImport = SkillsPage.extend({ imported: z.object({ added: z.array(z.string()), replaced: z.array(z.string()), skipped: z.array(z.string()) }) });
export type SkillsImport = z.infer<typeof SkillsImport>;
export type SkillEntry = z.output<typeof SkillInput>;

/** The "format" line of an exported skills file. */
export const SKILLS_FILE = 'nefertiti-skills';
/** A file bigger than this is not a skills file. */
export const SKILLS_FILE_MAX = 600_000;

/** Every skill as one JSON file: the names, "when to use" lines, instructions and whether each is on. Nothing else about the owner. */
export function skillsFile(skills: Pick<Skill, 'name' | 'description' | 'body' | 'enabled'>[]): string {
  return `${JSON.stringify({ format: SKILLS_FILE, version: 1, skills: skills.map((s) => ({ name: s.name, description: s.description, body: s.body, enabled: s.enabled })) }, null, 2)}\n`;
}

/** One skill as a SKILL.md: name and description at the top between "---" lines, the instructions underneath. */
export function skillFile(skill: Pick<Skill, 'name' | 'description' | 'body'>): string {
  return `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body}\n`;
}

function frontMatter(text: string): unknown {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  let key: string | null = null;
  for (const line of m[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
    if (field) {
      key = field[1]!.toLowerCase();
      const value = field[2]!.trim();
      // "description: >" and "description: |" put the text on the indented lines that follow.
      fields[key] = /^[>|][+-]?$/.test(value) ? '' : value;
    } else if (key && /^\s+\S/.test(line)) fields[key] = `${fields[key]} ${line.trim()}`.trim();
  }
  const plain = (value: string | undefined) => {
    if (value === undefined) return undefined;
    if (/^".*"$/.test(value)) {
      try {
        return String(JSON.parse(value));
      } catch {
        return value.slice(1, -1);
      }
    }
    return /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'") : value;
  };
  return { name: plain(fields.name), description: plain(fields.description), body: m[2] };
}

/**
 * Reads a skills file: the JSON this app exports, or a single SKILL.md. Returns the skills that are well formed and,
 * for each that is not, a line saying why. Nothing is saved by reading.
 */
export function readSkillsFile(text: string): { skills: SkillEntry[]; problems: string[] } {
  const raw = text.replace(/^﻿/, '').trim();
  if (!raw) return { skills: [], problems: ['That is empty.'] };
  if (raw.length > SKILLS_FILE_MAX) return { skills: [], problems: ['That is too big to be a skills file.'] };
  let entries: unknown[];
  if (raw.startsWith('---')) {
    const one = frontMatter(raw);
    if (!one) return { skills: [], problems: ['That starts like a SKILL.md, but its top section between the "---" lines is not closed.'] };
    entries = [one];
  } else {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      // Notes apps and phone keyboards turn straight quotes into curly ones, which breaks the file. Try it with them put back.
      try {
        data = JSON.parse(raw.replace(/[\u201C\u201D]/g, '"'));
      } catch {
        return { skills: [], problems: ['That is neither a skills file exported from here nor a SKILL.md.'] };
      }
    }
    const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { skills?: unknown }).skills) ? (data as { skills: unknown[] }).skills : data && typeof data === 'object' && 'name' in data ? [data] : null;
    if (!list) return { skills: [], problems: ['That file has no skills in it.'] };
    entries = list;
  }
  const skills: SkillEntry[] = [];
  const problems: string[] = [];
  for (const [i, entry] of entries.entries()) {
    const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const label = typeof e.name === 'string' && e.name.trim() ? `“${e.name.trim().slice(0, 40)}”` : `Skill ${i + 1}`;
    const read = SkillInput.safeParse({ name: e.name, description: e.description, body: e.body, ...(typeof e.enabled === 'boolean' ? { enabled: e.enabled } : {}) });
    if (!read.success) {
      const issue = read.error.issues[0];
      const field = issue?.path[0] === 'description' ? 'its “when to use” line' : issue?.path[0] === 'body' ? 'its instructions' : 'its name';
      const why = issue?.path[0] === 'name' ? 'a name is lower-case letters, digits and dashes, up to 40' : issue?.code === 'too_big' ? `${field} is too long` : `${field} is missing`;
      problems.push(`${label} was left out: ${why}.`);
    } else if (skills.some((s) => s.name === read.data.name)) problems.push(`${label} is in the file twice; the first one is used.`);
    else skills.push(read.data);
  }
  if (skills.length === 0 && problems.length === 0) problems.push('That file has no skills in it.');
  return { skills, problems };
}

/** Me → Nefertiti: the owner's own words, sent with every message. */
export const OwnerProfile = z.object({
  /** What she is for. */
  mission: z.string(),
  /** Who they are and what matters now. */
  about: z.string(),
  /** How they want her to work with them. */
  style: z.string(),
  /** The longest each text may be. */
  limit: z.number(),
});
export type OwnerProfile = z.infer<typeof OwnerProfile>;
export type OwnerProfilePatch = Partial<Pick<OwnerProfile, 'mission' | 'about' | 'style'>>;

export const UsageSummary = z.object({
  /** Which provider is active: "anthropic", "mock", or null when no API key is configured. */
  provider: z.string().nullable(),
  monthSpendUsd: z.number(),
  budgetUsd: z.number(),
  calls: z.array(ModelCall),
});
export type UsageSummary = z.infer<typeof UsageSummary>;

export const Voice = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Provider labels such as gender, accent, age. */
  labels: z.record(z.string(), z.string()),
  /** A short sample to listen to, hosted by the speech provider. */
  previewUrl: z.string().nullable(),
});
export type Voice = z.infer<typeof Voice>;

export const VoiceStatus = z.object({
  /** "elevenlabs", "mock", or null when voice is not set up. */
  provider: z.string().nullable(),
  /** The voice she speaks in, or null if none is chosen yet. */
  voiceId: z.string().nullable(),
  /** How fast she speaks: 1 is the voice's own pace. */
  speed: z.number().default(1),
});
export type VoiceStatus = z.infer<typeof VoiceStatus>;

/** The range the speech provider accepts. Outside it the voice starts to distort. */
export const VOICE_SPEED = { min: 0.7, max: 1.2 };
export const VoiceSpeed = z.object({ speed: z.number().min(VOICE_SPEED.min).max(VOICE_SPEED.max) });
export const VoiceChoice = z.object({ voiceId: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/) });
export const Transcript = z.object({ text: z.string() });
export type Transcript = z.infer<typeof Transcript>;

// ---------- Phase 3: connectors ----------

export const ConnectorKind = z.enum(['obsidian', 'trello', 'gcal', 'gmail']);
export type ConnectorKind = z.infer<typeof ConnectorKind>;

export const ConnectorInfo = z.object({
  id: z.string(),
  kind: ConnectorKind,
  name: z.string(),
  /** What items from this source are tagged unless the filter layer marks them private. */
  defaultSensitivity: Sensitivity,
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  itemCount: z.number(),
  privateCount: z.number(),
  /** Trello only: the boards she reads. */
  boards: z.array(z.object({ id: z.string(), name: z.string() })),
  /** True once the owner has let her change things here (add events, add cards, draft and send mail), each time with confirmation. */
  canWrite: z.boolean().default(false),
  /** Gmail: she may also mark, star, archive and trash mail. Granted separately from drafting and sending on older connections. */
  canFile: z.boolean().default(false),
  /** True when the owner let her read new items from here each night for things worth remembering. */
  learns: z.boolean().default(false),
});
export type ConnectorInfo = z.infer<typeof ConnectorInfo>;

export const ConnectorsPage = z.object({
  /** True when an Obsidian vault folder is mounted into the server. */
  vaultAvailable: z.boolean(),
  connectors: z.array(ConnectorInfo),
  /** Whether a Google OAuth client is set up on the server, and the redirect address it must allow. */
  google: z.object({ configured: z.boolean(), redirectUri: z.string() }).default({ configured: false, redirectUri: '' }),
  /** Trello set up in the server's environment: whether it is, and what is wrong with the values if they cannot be used. */
  trelloEnv: z.object({ used: z.boolean(), problem: z.string().nullable() }).default({ used: false, problem: null }),
});
export type ConnectorsPage = z.infer<typeof ConnectorsPage>;

export const ConnectorInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('obsidian') }),
  z.object({ kind: z.literal('trello'), key: z.string().trim().regex(/^[A-Za-z0-9]{16,128}$/, 'That does not look like a Trello API key.'), token: z.string().trim().regex(/^[A-Za-z0-9]{32,256}$/, 'That does not look like a Trello token.') }),
]);
export type ConnectorInput = z.infer<typeof ConnectorInput>;

export const ConnectorPatch = z.object({
  defaultSensitivity: Sensitivity.optional(),
  boardIds: z.array(z.string().regex(/^[A-Za-z0-9]{1,64}$/)).max(50).optional(),
  /** Trello: let her add cards. Google: only `false` is accepted here; turning it on goes through Google's consent screen. */
  write: z.boolean().optional(),
  /** Let her read new and changed items from here each night for things worth remembering. She only suggests. */
  learn: z.boolean().optional(),
});
export type ConnectorPatch = z.infer<typeof ConnectorPatch>;

export const TrelloBoardChoice = z.object({ id: z.string(), name: z.string(), selected: z.boolean() });
export type TrelloBoardChoice = z.infer<typeof TrelloBoardChoice>;
/** Boards to copy from Trello into the owner's own board. Trello itself is not changed. */
export const TrelloCopyInput = z.object({ boardIds: z.array(z.string().min(1).max(100)).min(1).max(20) });
export type TrelloCopyInput = z.infer<typeof TrelloCopyInput>;
export const TrelloCopyResult = z.object({
  copied: z.array(z.object({ name: z.string(), lists: z.number(), cards: z.number(), /** What did not fit, in words. */ left: z.array(z.string()) })),
  skipped: z.array(z.object({ name: z.string(), why: z.string() })),
});
export type TrelloCopyResult = z.infer<typeof TrelloCopyResult>;

export const ItemInfo = z.object({
  id: z.string(),
  kind: z.enum(['note', 'card', 'event', 'email']),
  source: z.string(),
  title: z.string(),
  place: z.string(),
  excerpt: z.string(),
  url: z.string().nullable(),
  sensitivity: Sensitivity,
  dueAt: z.string().nullable(),
  done: z.boolean(),
  updatedAt: z.string(),
});
export type ItemInfo = z.infer<typeof ItemInfo>;

/** Something with a date, for the Schedule. An all-day event belongs to a calendar day (`day`), not to an instant. */
export const ScheduleItem = ItemInfo.extend({ dueAt: z.string(), endAt: z.string().nullable(), allDay: z.boolean(), day: z.string().nullable() });
export type ScheduleItem = z.infer<typeof ScheduleItem>;

// ---------- Phase 4: the Atlas ----------

export const EntityKind = z.enum(['person', 'project', 'topic', 'place', 'org']);
export type EntityKind = z.infer<typeof EntityKind>;

// ---------- inference: what follows from memory ----------

/** Something she worked out from memories rather than was told. */
export const InferenceInfo = z.object({
  key: z.string(),
  kind: z.enum(['relation', 'age']),
  text: z.string(),
  /** The statements it follows from, in words. */
  because: z.array(z.string()),
  /** Private when any memory it rests on is private. */
  sensitivity: Sensitivity,
});
export type InferenceInfo = z.infer<typeof InferenceInfo>;

export const InferencePage = z.object({
  inferred: z.array(InferenceInfo),
  /** Ones the owner said were wrong. They are not drawn again unless brought back. */
  refused: z.array(z.object({ key: z.string(), text: z.string() })),
});
export type InferencePage = z.infer<typeof InferencePage>;

// ---------- Phase 6: backups ----------

export const BackupInfo = z.object({
  name: z.string(),
  createdAt: z.string(),
  bytes: z.number(),
  /** True once this file was decrypted and restored into a scratch database and the counts matched. */
  verified: z.boolean(),
  rows: z.record(z.string(), z.number()),
});
export type BackupInfo = z.infer<typeof BackupInfo>;

export const BackupStatus = z.object({
  enabled: z.boolean(),
  /** Why backups are off, when they are. */
  reason: z.string().nullable(),
  /** The owner's local time for the nightly backup. */
  at: z.string(),
  keep: z.number(),
  running: z.boolean(),
  lastError: z.string().nullable(),
  backups: z.array(BackupInfo),
});
export type BackupStatus = z.infer<typeof BackupStatus>;

// ---------- Phase 5: proactivity ----------

export const ProactiveSettings = z.object({
  enabled: z.boolean(),
  /** An IANA zone name, like "America/New_York". */
  timezone: z.string(),
  /** Local times as "HH:MM". */
  briefAt: z.string(),
  /** 0 is Sunday. */
  reviewDay: z.number().int().min(0).max(6),
  reviewAt: z.string(),
  quietStart: z.string(),
  quietEnd: z.string(),
  /** When she looks over the day herself and raises what she noticed. Null: she does not. */
  noticeAt: z.string().nullable(),
  /** Whether new mail that needs the owner is raised. An older server says nothing, which means no. */
  mailAlerts: z.boolean().default(false),
  maxPerDay: z.number(),
  /** False when no model is set up, so briefs and reviews cannot be written. */
  modelReady: z.boolean(),
});
export type ProactiveSettings = z.infer<typeof ProactiveSettings>;

export const ProactivePatch = z.object({
  enabled: z.boolean().optional(),
  timezone: z.string().min(1).max(64).optional(),
  briefAt: z.string().optional(),
  reviewDay: z.number().int().min(0).max(6).optional(),
  reviewAt: z.string().optional(),
  quietStart: z.string().optional(),
  quietEnd: z.string().optional(),
  noticeAt: z.string().nullable().optional(),
  mailAlerts: z.boolean().optional(),
});
export type ProactivePatch = z.infer<typeof ProactivePatch>;

export const PushStatus = z.object({
  /** The server's public key; a browser needs it to subscribe. */
  publicKey: z.string(),
  /** How many browsers are subscribed. */
  browsers: z.number(),
  /** Whether this server can send to phones (it has an Apple key). An older server says nothing, which means no. */
  phonePush: z.boolean().default(false),
  /** How many phones are registered. */
  phones: z.number().default(0),
});
export type PushStatus = z.infer<typeof PushStatus>;

/** What a browser hands over after the owner allows notifications there. */
export const PushSubscribeInput = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});
export type PushSubscribeInput = z.infer<typeof PushSubscribeInput>;

/** What the phone app hands over after the owner allows notifications there: the address Apple gave that install. */
export const PushDeviceInput = z.object({
  token: z.string().regex(/^[0-9a-f]{64,200}$/, 'That is not a device token.'),
  /** True for a build run from Xcode, which Apple reaches through its sandbox. */
  sandbox: z.boolean().default(false),
});
export type PushDeviceInput = z.input<typeof PushDeviceInput>;

/** Something she raised without being asked. */
export const Nudge = z.object({
  id: z.string(),
  kind: z.enum(['brief', 'review', 'due', 'event', 'notice']),
  title: z.string(),
  text: z.string(),
  /** For a brief or review: the reply in the Stream that holds all of it. */
  messageId: z.string().nullable(),
  itemId: z.string().nullable(),
  /** For a reminder from her own task list: the task. It can be finished or put off from the nudge. */
  taskId: z.string().nullable().default(null),
  /** For a reminder: the card or event in the app it came from, when that app gives a link. */
  url: z.string().nullable(),
  createdAt: z.string(),
});
export type Nudge = z.infer<typeof Nudge>;

/** The id of the owner's own place on the map. It is not a stored entity, so it cannot be renamed or hidden. */
export const ME_ID = 'me';

export const AtlasNode = z.object({
  id: z.string(),
  name: z.string(),
  kind: EntityKind,
  factCount: z.number(),
  itemCount: z.number(),
  /** True for the owner: the middle of the map, joined to whoever and whatever their own memories mention. */
  me: z.boolean().optional(),
  /** True when the owner said private memories and notes that name this may always be used. */
  alwaysAllow: z.boolean().optional(),
  /** Other names it is matched by, so a search for a nickname finds it. */
  aliases: z.array(z.string()).optional(),
  /** Where the owner put it on the whole map, as a share of its width and height. Absent: the layout decides. */
  pin: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  /**
   * When it last came up: the newest change to a memory that names it, a change to a note, card or email that
   * does, or an event or due date that names it (one still to come counts as now).
   */
  lastAt: z.string().optional(),
});
export type AtlasNode = z.infer<typeof AtlasNode>;

export const Atlas = z.object({
  nodes: z.array(AtlasNode),
  /**
   * Two entities mentioned by the same memory or item; weight is how many times. `source` marks a line from
   * the owner to something no memory names, known only from their notes, cards, calendar or mail.
   */
  edges: z.array(z.object({ a: z.string(), b: z.string(), weight: z.number(), source: z.boolean().optional() })),
  /** Pairs that look like one thing entered twice. Only a suggestion: the owner merges them or says they differ. */
  duplicates: z.array(z.object({ a: z.string(), b: z.string(), reason: z.string() })).optional(),
});
export type Atlas = z.infer<typeof Atlas>;

/** What two places on the map share: the memories and items that mention both. */
export const Connection = z.object({
  a: AtlasNode,
  b: AtlasNode,
  facts: z.array(z.object({ id: z.string(), text: z.string(), subject: z.string(), sensitivity: Sensitivity })),
  items: z.array(ItemInfo),
  /** How many there are in all; the lists hold the newest. */
  factCount: z.number(),
  itemCount: z.number(),
});
export type Connection = z.infer<typeof Connection>;

/** One place on the map with everything joined to it, and the lines among those: the map with the rest taken away. */
export function focusAtlas(data: Atlas, id: string): Atlas {
  const keep = new Set([id]);
  for (const e of data.edges) if (e.a === id || e.b === id) keep.add(e.a === id ? e.b : e.a);
  return { nodes: data.nodes.filter((n) => keep.has(n.id)), edges: data.edges.filter((e) => keep.has(e.a) && keep.has(e.b)) };
}

const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Places on the map that match what was typed, best first: a name that starts with it, then a word in the
 * name that starts with it, then another name it goes by, then the letters anywhere in the name.
 */
export function searchAtlas(nodes: AtlasNode[], query: string, limit = 8): AtlasNode[] {
  const q = plain(query);
  if (!q) return [];
  const scored: { node: AtlasNode; score: number }[] = [];
  for (const node of nodes) {
    const name = plain(node.name);
    const aliases = (node.aliases ?? []).map(plain);
    const score = name === q ? 0 : name.startsWith(q) ? 1 : name.split(' ').some((w) => w.startsWith(q)) ? 2 : aliases.some((a) => a.split(' ').some((w) => w.startsWith(q))) ? 3 : name.includes(q) ? 4 : aliases.some((a) => a.includes(q)) ? 5 : -1;
    if (score >= 0) scored.push({ node, score });
  }
  return scored
    .sort((x, y) => x.score - y.score || y.node.factCount * 3 + y.node.itemCount - (x.node.factCount * 3 + x.node.itemCount) || x.node.name.localeCompare(y.node.name))
    .slice(0, limit)
    .map((r) => r.node);
}

export const EntityDetail = z.object({
  node: AtlasNode,
  aliases: z.array(z.string()),
  facts: z.array(z.object({ id: z.string(), text: z.string(), subject: z.string(), sensitivity: Sensitivity })),
  items: z.array(ItemInfo),
  related: z.array(z.object({ id: z.string(), name: z.string(), kind: EntityKind, weight: z.number() })),
  /** What she has worked out about this person from memory. */
  inferred: z.array(InferenceInfo).default([]),
  /** Events and due dates still to come that name it, soonest first. */
  upcoming: z.array(ItemInfo).default([]),
});
export type EntityDetail = z.infer<typeof EntityDetail>;

/**
 * Where each entity sits on the map. A small force layout: connected things pull together,
 * everything pushes apart, and it all leans toward the middle. Same input, same picture.
 * `centre` puts one entity in the middle instead of the owner, for a map focused on it.
 */
export function layoutAtlas(data: Atlas, w: number, h: number, centre?: string): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  const n = data.nodes.length;
  const spread = Math.min(w, h) / 640;
  data.nodes.forEach((node, i) => {
    const angle = (i / Math.max(1, n)) * Math.PI * 2;
    const r = (120 + (i % 5) * 45) * spread;
    pos.set(node.id, { x: w / 2 + Math.cos(angle) * r * (w >= h ? 1.4 : 1), y: h / 2 + Math.sin(angle) * r * (h > w ? 1.3 : 1) });
  });
  // First the picture as it would be with nothing moved by hand, then what the owner placed is put where they
  // left it and only its surroundings give way. Moving one circle does not reshuffle the rest of the map.
  const plain: Atlas = { ...data, nodes: data.nodes.map(({ pin: _pin, ...node }) => node) };
  const middle = atlasFixed(plain, w, h, centre, pos);
  for (let step = 0; step < 260; step++) relaxAtlas(data, pos, w, h, middle, 30 * (1 - step / 260) + 1);
  const fixed = atlasFixed(data, w, h, centre, pos);
  if (fixed.size > middle.size) for (let step = 0; step < 60; step++) relaxAtlas(data, pos, w, h, fixed, 6 * (1 - step / 60) + 1);
  return pos;
}

/**
 * What the layout may not move, each put in its place: the owner in the middle (or what the map is focused
 * on), and everything the owner put somewhere themselves. A focused map is a different picture, so the
 * owner's places on the whole map are not used there.
 */
export function atlasFixed(data: Atlas, w: number, h: number, centre: string | undefined, pos: Map<string, { x: number; y: number }>): Set<string> {
  const fixed = new Set<string>();
  const focused = centre !== undefined && pos.has(centre);
  const middle = focused ? centre : data.nodes.find((node) => node.me)?.id;
  if (middle) {
    pos.set(middle, { x: w / 2, y: h / 2 });
    fixed.add(middle);
  }
  if (!focused) {
    for (const node of data.nodes) {
      if (!node.pin || node.id === middle) continue;
      pos.set(node.id, { x: node.pin.x * w, y: node.pin.y * h });
      fixed.add(node.id);
    }
  }
  return fixed;
}

/**
 * One step of the layout, moving `pos` in place: everything pushes apart, joined things pull together, and it
 * all leans toward the middle. `heat` caps how far anything moves in the step. What is in `fixed` stays put
 * and still pushes and pulls the rest, so a circle held under a finger drags its neighbours along.
 */
export function relaxAtlas(data: Atlas, pos: Map<string, { x: number; y: number }>, w: number, h: number, fixed: Set<string>, heat: number): void {
  const nodes = data.nodes.filter((node) => pos.has(node.id));
  const n = nodes.length;
  const padX = Math.min(70, w * 0.12);
  const padY = Math.min(40, h * 0.08);
  const k = Math.sqrt((w * h) / Math.max(1, n)) * 0.75;
  // Lean harder along the short side so the map fills the long one.
  const pullX = w >= h ? 0.06 : 0.09;
  const pullY = w >= h ? 0.09 : 0.06;
  const move = new Map<string, { x: number; y: number }>(nodes.map((node) => [node.id, { x: 0, y: 0 }]));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = pos.get(nodes[i]!.id)!;
      const b = pos.get(nodes[j]!.id)!;
      const dx = a.x - b.x || 0.01;
      const dy = a.y - b.y || 0.01;
      const f = (k * k) / (dx * dx + dy * dy);
      move.get(nodes[i]!.id)!.x += dx * f;
      move.get(nodes[i]!.id)!.y += dy * f;
      move.get(nodes[j]!.id)!.x -= dx * f;
      move.get(nodes[j]!.id)!.y -= dy * f;
    }
  }
  for (const e of data.edges) {
    const a = pos.get(e.a);
    const b = pos.get(e.b);
    if (!a || !b) continue;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const f = (d / k) * Math.min(2, 0.6 + e.weight * 0.2);
    move.get(e.a)!.x -= dx * f;
    move.get(e.a)!.y -= dy * f;
    move.get(e.b)!.x += dx * f;
    move.get(e.b)!.y += dy * f;
  }
  for (const node of nodes) {
    if (fixed.has(node.id)) continue;
    const p = pos.get(node.id)!;
    const m = move.get(node.id)!;
    m.x += (w / 2 - p.x) * pullX;
    m.y += (h / 2 - p.y) * pullY;
    const len = Math.sqrt(m.x * m.x + m.y * m.y) || 1;
    p.x = Math.min(w - padX, Math.max(padX, p.x + (m.x / len) * Math.min(len, heat)));
    p.y = Math.min(h - padY, Math.max(padY, p.y + (m.y / len) * Math.min(len, heat)));
  }
}

const DAY_MS = 86_400_000;
/** After this long with nothing new, a place on the map is drawn faded. */
export const ATLAS_QUIET_DAYS = 90;

/** Whole days since it last came up. Null when that is not known, and for the owner. */
export function atlasAge(node: AtlasNode, now: Date): number | null {
  if (node.me || !node.lastAt) return null;
  const at = Date.parse(node.lastAt);
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((now.getTime() - at) / DAY_MS));
}

/** True when nothing about it has changed in months. */
export const atlasQuiet = (node: AtlasNode, now: Date) => (atlasAge(node, now) ?? 0) > ATLAS_QUIET_DAYS;

export type AtlasSince = 'any' | 'month' | 'week';

/** True when it came up within the time asked for. The owner always did. */
export function atlasWithin(node: AtlasNode, since: AtlasSince, now: Date): boolean {
  if (since === 'any' || node.me) return true;
  const age = atlasAge(node, now);
  return age !== null && age <= (since === 'week' ? 7 : 30);
}

/** "today", "3 days ago", "2 weeks ago", "5 months ago". Empty when it is not known. */
export function atlasAgo(node: AtlasNode, now: Date): string {
  const days = atlasAge(node, now);
  if (days === null) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

export type AtlasOrder = 'recent' | 'most' | 'name';

/** The map as a list, without the owner: newest first, most said about first, or by name. */
export function sortAtlas(nodes: AtlasNode[], by: AtlasOrder): AtlasNode[] {
  const weight = (n: AtlasNode) => n.factCount * 3 + n.itemCount;
  const at = (n: AtlasNode) => (n.lastAt ? Date.parse(n.lastAt) || 0 : 0);
  const byName = (a: AtlasNode, b: AtlasNode) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  return nodes
    .filter((n) => !n.me)
    .sort((a, b) => (by === 'name' ? 0 : by === 'recent' ? at(b) - at(a) || weight(b) - weight(a) : weight(b) - weight(a) || at(b) - at(a)) || byName(a, b));
}

/** What is asked when the owner wants a review of one place on the map. Sent scoped to it, like any message. */
export const entityReviewAsk = (name: string) => `Review where things stand with ${name}: what is recent, what looks stuck or forgotten, and what you would do next.`;

/** How big an entity is drawn: more memories and items, bigger circle. */
export const atlasNodeSize = (n: AtlasNode) => (n.me ? 26 : 9 + Math.min(22, Math.sqrt(n.factCount * 3 + n.itemCount) * 3.2));

export const EntityPatch = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  kind: EntityKind.optional(),
  hidden: z.boolean().optional(),
  alwaysAllow: z.boolean().optional(),
  /** Where to keep it on the map; null hands it back to the layout. */
  pin: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).nullable().optional(),
});
export type EntityPatch = z.infer<typeof EntityPatch>;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ClientOptions {
  /** e.g. "/api" on the web (same-origin proxy) or "http://192.168.1.20:4000" on mobile. */
  baseUrl: string;
  /** Bearer token for clients that cannot use the session cookie (mobile). */
  getToken?: () => string | null | undefined | Promise<string | null | undefined>;
  fetch?: typeof fetch;
}

export function createClient(opts: ClientOptions) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, '');

  async function call<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    const token = await opts.getToken?.();
    if (token) headers.authorization = `Bearer ${token}`;

    let res: Response;
    try {
      res = await doFetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'include',
      });
    } catch {
      throw new ApiError(0, 'network', 'Could not reach the server.');
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `Request failed (${res.status}).`);
    }
    return schema.parse(json);
  }

  return {
    /** The server address this client talks to, without a trailing slash. */
    baseUrl: base,
    health: () => call(Health, 'GET', '/health'),
    authStatus: () => call(AuthStatus, 'GET', '/auth/status'),
    setup: (input: SetupInput) => call(Session, 'POST', '/auth/setup', input),
    login: (input: LoginInput) => call(Session, 'POST', '/auth/login', input),
    logout: () => call(z.object({ ok: z.boolean() }), 'POST', '/auth/logout'),
    me: () => call(User, 'GET', '/me'),

    conversations: () => call(z.array(Conversation), 'GET', '/conversations'),
    messages: (conversationId: string) => call(z.array(ChatMessage), 'GET', `/conversations/${conversationId}/messages`),

    facts: () => call(z.array(Fact), 'GET', '/facts'),
    addFact: (input: FactInput) => call(Fact, 'POST', '/facts', input),
    updateFact: (id: string, patch: FactPatch) => call(Fact, 'PATCH', `/facts/${id}`, patch),
    deleteFact: (id: string) => call(z.object({ ok: z.boolean() }), 'DELETE', `/facts/${id}`),
    restoreFact: (id: string) => call(Fact, 'POST', `/facts/${id}/restore`),
    usage: () => call(UsageSummary, 'GET', '/usage'),

    /** The newest moments before `before` (an ISO time), oldest first. */
    stream: (before?: string) => call(StreamPage, 'GET', `/stream${before ? `?before=${encodeURIComponent(before)}` : ''}`),
    files: () => call(z.array(FileInfo), 'GET', '/files'),
    deleteFile: (id: string) => call(z.object({ ok: z.boolean() }), 'DELETE', `/files/${id}`),
    fileUrl: (id: string) => `${base}/files/${id}/content`,
    /** `file` is a Blob/File on the web, or `{ uri, name, type }` in React Native. */
    async uploadFile(file: unknown, name?: string): Promise<FileInfo> {
      const form = new FormData();
      if (name) form.append('file', file as Blob, name);
      else form.append('file', file as Blob);
      const headers: Record<string, string> = {};
      const token = await opts.getToken?.();
      if (token) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await doFetch(base + '/files', { method: 'POST', headers, body: form, credentials: 'include' });
      } catch {
        throw new ApiError(0, 'network', 'Could not reach the server.');
      }
      const json: any = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `Upload failed (${res.status}).`);
      return FileInfo.parse(json);
    },
    exportUrl: () => base + '/export',
    /** Reads an export file. With apply false nothing is written: the answer says what would be added. */
    async importExport(file: unknown, input: { apply: boolean; conversations: boolean }): Promise<ImportSummary> {
      const form = new FormData();
      form.append('file', file as Blob);
      const headers: Record<string, string> = {};
      const token = await opts.getToken?.();
      if (token) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await doFetch(`${base}/import?apply=${input.apply ? 1 : 0}&conversations=${input.conversations ? 1 : 0}`, { method: 'POST', headers, body: form, credentials: 'include' });
      } catch {
        throw new ApiError(0, 'network', 'Could not reach the server.');
      }
      const json: any = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `Import failed (${res.status}).`);
      return ImportSummary.parse(json);
    },

    connectors: () => call(ConnectorsPage, 'GET', '/connectors'),
    addConnector: (input: ConnectorInput) => call(ConnectorInfo, 'POST', '/connectors', input),
    updateConnector: (id: string, patch: ConnectorPatch) => call(ConnectorInfo, 'PATCH', `/connectors/${id}`, patch),
    syncConnector: (id: string) => call(ConnectorInfo, 'POST', `/connectors/${id}/sync`),
    removeConnector: (id: string) => call(z.object({ ok: z.boolean() }), 'DELETE', `/connectors/${id}`),
    /** Starts Google sign-in for Calendar or Gmail. Send the browser to the returned address. */
    /** `write` asks Google for permission to change things too; it also upgrades a connection that is read-only. */
    startGoogle: (kind: 'gcal' | 'gmail', write = false) => call(z.object({ url: z.string() }), 'POST', '/connectors/google/start', { kind, write }),
    /** `always` also stops her asking for this kind of change, when the action says it can (`standing`). */
    confirmAction: (id: string, always = false) => call(Action, 'POST', `/actions/${id}/confirm`, always ? { always: true } : undefined),
    allowances: () => call(z.array(Allowance), 'GET', '/allowances'),
    deleteAllowance: (id: string) => call(z.object({ ok: z.boolean() }), 'DELETE', `/allowances/${id}`),
    cancelAction: (id: string) => call(Action, 'POST', `/actions/${id}/cancel`),
    trelloBoards: (id: string) => call(z.array(TrelloBoardChoice), 'GET', `/connectors/${id}/boards`),
    copyTrelloBoards: (id: string, input: TrelloCopyInput) => call(TrelloCopyResult, 'POST', `/connectors/${id}/copy-boards`, input),
    items: (q?: string) => call(z.array(ItemInfo), 'GET', `/items${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    /** Events and cards with a date between two instants, soonest first. */
    schedule: (from: Date, to: Date) => call(z.array(ScheduleItem), 'GET', `/schedule?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),

    atlas: () => call(Atlas, 'GET', '/atlas'),
    /** Asks the model to look for new people, projects and topics, then re-links everything. */
    rebuildAtlas: () => call(Atlas, 'POST', '/atlas/rebuild'),
    /** `fresh` re-reads what mentions everything first, for right after a memory was added. */
    entity: (id: string, fresh = false) => call(EntityDetail, 'GET', `/atlas/${id}${fresh ? '?fresh=1' : ''}`),
    /** Everything the owner allowed for good, including what has dropped off the map. */
    allowedTopics: () => call(z.array(AtlasNode), 'GET', '/atlas/allowed'),
    updateEntity: (id: string, patch: EntityPatch) => call(AtlasNode, 'PATCH', `/atlas/${id}`, patch),
    /** Folds one place on the map into another: `into` keeps its name and gains the other's names. */
    mergeEntity: (id: string, into: string) => call(AtlasNode, 'POST', `/atlas/${id}/merge`, { into }),
    /** Says two places on the map are different things, so they are not offered as duplicates again. */
    keepApart: (id: string, other: string) => call(z.object({ ok: z.boolean() }), 'POST', `/atlas/${id}/apart`, { other }),
    /** The memories and items that mention both. */
    connection: (a: string, b: string) => call(Connection, 'GET', `/atlas/${a}/with/${b}`),
    /** Suggestions for tidying memory: duplicates, old ones said in fewer words, and pairs that disagree. */
    tidy: () => call(TidyPage, 'GET', '/tidy'),
    runTidy: () => call(TidyPage, 'POST', '/tidy/run'),
    /** `keep` is needed for a conflict: the memory that is true. */
    acceptTidy: (id: string, keep?: string) => call(TidyPage, 'POST', `/tidy/${id}/accept`, { keep }),
    dismissTidy: (id: string) => call(TidyPage, 'POST', `/tidy/${id}/dismiss`, {}),
    /** Reads one uploaded file for things worth remembering. They arrive as suggestions. */
    learnFromFile: (id: string) => call(TidyPage, 'POST', `/files/${id}/learn`, {}),
    undoTidy: (id: string) => call(TidyPage, 'POST', `/tidy/${id}/undo`, {}),
    /** Whether search by meaning is on, and how many normal memories and items have a vector yet. */
    embeddings: () => call(z.object({ provider: z.string().nullable(), model: z.string().nullable(), embedded: z.number(), pending: z.number() }), 'GET', '/embeddings'),
    inferences: () => call(InferencePage, 'GET', '/inferences'),
    /** Says a conclusion is wrong; it is not drawn again. */
    refuseInference: (key: string) => call(InferencePage, 'POST', '/inferences/refuse', { key }),
    restoreInference: (key: string) => call(InferencePage, 'POST', '/inferences/restore', { key }),
    backups: () => call(BackupStatus, 'GET', '/backups'),
    /** Takes a backup now and waits for it to be verified. */
    runBackup: () => call(BackupStatus, 'POST', '/backups/run'),
    models: () => call(ModelSettings, 'GET', '/models'),
    /** Replaces every choice made here; an empty one puts the server's settings back in force. */
    setModels: (chosen: ModelChoices) => call(ModelSettings, 'PUT', '/models', chosen),
    webAccess: () => call(WebSettings, 'GET', '/web'),
    setWebAccess: (enabled: boolean) => call(WebSettings, 'PUT', '/web', { enabled }),
    mcp: () => call(McpPage, 'GET', '/mcp'),
    setMcp: (name: string, patch: McpPatch) => call(McpPage, 'PUT', `/mcp/${encodeURIComponent(name)}`, patch),
    addMcp: (server: McpAdd) => call(McpPage, 'POST', '/mcp', server),
    removeMcp: (name: string) => call(McpPage, 'DELETE', `/mcp/${encodeURIComponent(name)}`),
    /** Sends her off to work on something in the background. Answers at once; the result arrives later as a reply. */
    startErrand: (input: ErrandInput) => call(ErrandStarted, 'POST', '/errands', input),
    errand: (id: string) => call(Errand, 'GET', `/errands/${id}`),
    /** Accepts an errand she offered. */
    acceptErrand: (id: string) => call(Errand, 'POST', `/errands/${id}/start`),
    stopErrand: (id: string) => call(Errand, 'POST', `/errands/${id}/stop`),
    routines: () => call(z.array(Routine), 'GET', '/routines'),
    addRoutine: (input: RoutineInput) => call(Routine, 'POST', '/routines', input),
    setRoutine: (id: string, patch: RoutinePatch) => call(Routine, 'PATCH', `/routines/${id}`, patch),
    /** Saves a routine she offered, with any change to its time made on the card. */
    saveRoutine: (id: string, patch: RoutinePatch = {}) => call(Routine, 'POST', `/routines/${id}/save`, patch),
    runRoutine: (id: string) => call(Routine, 'POST', `/routines/${id}/run`),
    deleteRoutine: (id: string) => call(z.object({ ok: z.boolean() }), 'DELETE', `/routines/${id}`),
    tasks: (state: 'open' | 'done' | 'all' = 'open') => call(TasksPage, 'GET', `/tasks?state=${state}`),
    addTask: (input: TaskInput) => call(TasksPage, 'POST', '/tasks', input),
    setTask: (id: string, patch: TaskPatch) => call(TasksPage, 'PATCH', `/tasks/${id}`, patch),
    removeTask: (id: string) => call(TasksPage, 'DELETE', `/tasks/${id}`),
    boards: () => call(BoardsPage, 'GET', '/boards'),
    addBoard: (input: BoardInput) => call(BoardsPage, 'POST', '/boards', input),
    setBoard: (id: string, patch: BoardPatch) => call(BoardsPage, 'PATCH', `/boards/${id}`, patch),
    removeBoard: (id: string) => call(BoardsPage, 'DELETE', `/boards/${id}`),
    addBoardList: (boardId: string, input: BoardListInput) => call(BoardsPage, 'POST', `/boards/${boardId}/lists`, input),
    setBoardList: (id: string, patch: BoardListPatch) => call(BoardsPage, 'PATCH', `/board-lists/${id}`, patch),
    removeBoardList: (id: string) => call(BoardsPage, 'DELETE', `/board-lists/${id}`),
    addBoardCard: (input: BoardCardInput) => call(BoardsPage, 'POST', '/board-cards', input),
    setBoardCard: (id: string, patch: BoardCardPatch) => call(BoardsPage, 'PATCH', `/board-cards/${id}`, patch),
    removeBoardCard: (id: string) => call(BoardsPage, 'DELETE', `/board-cards/${id}`),
    skills: () => call(SkillsPage, 'GET', '/skills'),
    addSkill: (input: SkillInput) => call(SkillsPage, 'POST', '/skills', input),
    updateSkill: (id: string, patch: Partial<SkillInput>) => call(SkillsPage, 'PUT', `/skills/${id}`, patch),
    deleteSkill: (id: string) => call(SkillsPage, 'DELETE', `/skills/${id}`),
    /** Adds skills read from a file. Ones whose name the owner already has are skipped unless `replace` is set. */
    importSkills: (skills: SkillInput[], replace = false) => call(SkillsImport, 'POST', '/skills/import', { skills, replace }),
    profile: () => call(OwnerProfile, 'GET', '/profile'),
    setProfile: (patch: OwnerProfilePatch) => call(OwnerProfile, 'PUT', '/profile', patch),
    proactive: () => call(ProactiveSettings, 'GET', '/proactive'),
    setProactive: (patch: ProactivePatch) => call(ProactiveSettings, 'PUT', '/proactive', patch),
    checkProactive: () => call(z.object({ added: z.number() }), 'POST', '/proactive/check'),
    push: () => call(PushStatus, 'GET', '/push'),
    subscribePush: (input: PushSubscribeInput) => call(PushStatus, 'POST', '/push/subscribe', input),
    unsubscribePush: (endpoint: string) => call(PushStatus, 'POST', '/push/unsubscribe', { endpoint }),
    addPushDevice: (input: PushDeviceInput) => call(PushStatus, 'POST', '/push/device', input),
    removePushDevice: (token: string) => call(PushStatus, 'POST', '/push/device/remove', { token }),
    testPush: () => call(z.object({ sent: z.number() }), 'POST', '/push/test'),
    nudges: () => call(z.array(Nudge), 'GET', '/nudges'),
    /** Pass "all" to clear every nudge. */
    /** Answers a reminder from the task list: finished, or put off for an hour or until tomorrow morning. */
    answerTaskNudge: (id: string, answer: 'done' | 'hour' | 'tomorrow') => call(z.object({ ok: z.boolean() }), 'POST', `/nudges/${id}/task`, { answer }),
    dismissNudge: (id: string) => call(z.object({ ok: z.boolean() }), 'POST', `/nudges/${id}/dismiss`),

    voice: () => call(VoiceStatus, 'GET', '/voice'),
    voices: () => call(z.array(Voice), 'GET', '/voice/voices'),
    setVoice: (voiceId: string) => call(VoiceStatus, 'PUT', '/voice/voice', { voiceId }),
    /** Where one of her replies can be heard. Needs the session cookie or bearer token like any other call. */
    setVoiceSpeed: (speed: number) => call(VoiceStatus, 'PUT', '/voice/speed', { speed }),
    speakUrl: (messageId: string) => `${base}/voice/speak/${messageId}`,
    /** One stretch of a reply being read aloud while it is written (a `speech` event's id). */
    speechUrl: (partId: string) => `${base}/voice/part/${partId}`,
    /** Speech to text. `audio` is a Blob on the web, or `{ uri, name, type }` in React Native. */
    async transcribe(audio: unknown, name?: string): Promise<Transcript> {
      const form = new FormData();
      if (name) form.append('file', audio as Blob, name);
      else form.append('file', audio as Blob);
      const headers: Record<string, string> = {};
      const token = await opts.getToken?.();
      if (token) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await doFetch(base + '/voice/transcribe', { method: 'POST', headers, body: form, credentials: 'include' });
      } catch {
        throw new ApiError(0, 'network', 'Could not reach the server.');
      }
      const json: any = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `Request failed (${res.status}).`);
      return Transcript.parse(json);
    },

    /** Sends a message and calls `onEvent` for each event on the reply stream. Resolves when the stream ends. */
    async chat(input: ChatInput, onEvent: (event: ChatEvent) => void, signal?: AbortSignal): Promise<void> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      const token = await opts.getToken?.();
      if (token) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await doFetch(base + '/chat', { method: 'POST', headers, body: JSON.stringify(input), credentials: 'include', signal });
      } catch {
        throw new ApiError(0, 'network', 'Could not reach the server.');
      }
      if (!res.ok || !res.body) {
        const json: any = await res.json().catch(() => null);
        throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? `Request failed (${res.status}).`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const parsed = ChatEvent.safeParse(JSON.parse(line.slice(6)));
            if (parsed.success) onEvent(parsed.data);
          }
        }
      }
    },
  };
}
export type Client = ReturnType<typeof createClient>;

export * from './format';
