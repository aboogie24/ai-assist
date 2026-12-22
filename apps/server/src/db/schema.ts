import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, vector } from 'drizzle-orm/pg-core';
import type { ModelChoices } from '@ai-assist/router';
import { maybeSealedText, sealedText } from '../atrest.ts';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

// Single owner today. Tables keep a user id so more accounts can be added later.
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  // The stock voice she speaks in. Null until one is chosen under Me.
  voiceId: text('voice_id'),
  // How fast she speaks. 1 is the voice's own pace.
  voiceSpeed: doublePrecision('voice_speed').notNull().default(1),
  // Proactivity: off until the owner turns it on, because a scheduled brief spends money on its own.
  proactive: boolean('proactive').notNull().default(false),
  // An IANA zone name ("America/New_York"), set from the browser when proactivity is turned on.
  timezone: text('timezone').notNull().default('UTC'),
  // Local times as "HH:MM".
  briefAt: text('brief_at').notNull().default('07:30'),
  // 0 is Sunday.
  reviewDay: integer('review_day').notNull().default(0),
  reviewAt: text('review_at').notNull().default('18:00'),
  quietStart: text('quiet_start').notNull().default('22:00'),
  quietEnd: text('quiet_end').notNull().default('07:00'),
  // When she looks over the day herself and raises what she noticed. Null: she does not.
  noticeAt: text('notice_at').default('15:00'),
  // The owner's local date she last did that, so it happens once a day even across restarts.
  lastNoticeDay: text('last_notice_day'),
  // Whether new mail that needs the owner is raised as a nudge. Off until they turn it on: each look sends the new mail to the model.
  mailAlerts: boolean('mail_alerts').notNull().default(false),
  // Mail stored up to this moment has been looked at. Null until the first look, which raises nothing.
  mailSeenAt: timestamp('mail_seen_at', { withTimezone: true }),
  // Names of the starter skills this account has already been offered, so one the owner removed never comes back.
  starterSkills: jsonb('starter_skills').$type<string[]>().notNull().default([]),
  // The last local day memory was looked over for duplicates. Marked before the look, so a failure never loops.
  lastTidyDay: text('last_tidy_day'),
  // Whether she may search the web and read pages. Off until the owner turns it on: queries leave the server.
  webAccess: boolean('web_access').notNull().default(false),
  // The owner's own model choices, made under Me. Empty: the server's settings decide. See ModelChoices in the router.
  modelChoices: jsonb('model_choices').$type<ModelChoices>().notNull().default({}),
  // In the owner's own words, sent with every message: what she is for, who they are, how to work with them.
  mission: text('mission').notNull().default(''),
  aboutOwner: text('about_owner').notNull().default(''),
  workStyle: text('work_style').notNull().default(''),
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  // Only a hash of the session token is stored.
  tokenHash: text('token_hash').notNull().unique(),
  userAgent: text('user_agent'),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

// Keys the owner hands to another assistant so it can read here over MCP (see mcp-serve.ts). Each one can only read,
// and never what is marked private. Made, listed and taken back with the access-token command.
export const accessTokens = pgTable(
  'access_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // What the owner calls it: the assistant it was made for.
    name: text('name').notNull(),
    // Only a hash of the token is stored, as with a session.
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    // Set when the owner takes it back. Kept, so the list still says it existed.
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('access_tokens_user_idx').on(t.userId)],
);

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Episodes: the raw record of what was said.
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    model: text('model'),
    taskClass: text('task_class', { enum: ['deep', 'general', 'quick'] }),
    // The class this reply started on, when it was handed to the next one up part-way. Null: it was not.
    steppedFrom: text('stepped_from', { enum: ['deep', 'general', 'quick'] }),
    withheldPrivate: integer('withheld_private').notNull().default(0),
    // The people and topics the held-back ones name, so the owner can be offered "always for this one". Never sent to a model.
    withheldTopics: jsonb('withheld_topics').$type<{ id: string; name: string }[]>().notNull().default([]),
    // Uploaded files the owner attached to this message.
    fileIds: jsonb('file_ids').$type<string[]>().notNull().default([]),
    // What this reply took from the web: how many searches and pages, and the pages it rests on. Null: it did not use the web.
    web: jsonb('web').$type<{ searches: number; fetches: number; sources: { url: string; title: string }[] }>(),
    // She answered without the web and said this one needed it: the owner is offered the same question searched.
    webWanted: boolean('web_wanted').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

// Facts: statements she holds about the owner and their world.
export const facts = pgTable(
  'facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Stored encrypted (see atrest.ts); read back as plain text.
    text: sealedText('text').notNull(),
    subject: text('subject').notNull().default('You'),
    sensitivity: text('sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
    source: text('source').notNull(),
    sourceMessageId: uuid('source_message_id').references(() => messages.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // Soft delete, so "forget" can be undone.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('facts_user_idx').on(t.userId, t.deletedAt)],
);

export const factHistory = pgTable('fact_history', {
  id: uuid('id').primaryKey().defaultRandom(),
  factId: uuid('fact_id')
    .notNull()
    .references(() => facts.id, { onDelete: 'cascade' }),
  change: text('change').notNull(),
  previousText: sealedText('previous_text'),
  createdAt: createdAt(),
});

// Ledger of every model and speech call: what it cost and which memories left the server.
export const modelCalls = pgTable(
  'model_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: ['chat', 'classify', 'extract', 'transcribe', 'speak', 'entities', 'nudge', 'tidy', 'learn', 'embed'] }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    taskClass: text('task_class', { enum: ['deep', 'general', 'quick'] }),
    // The kind of work a chat call was routed as (private, pictures, code, writing, other). Null: not a chat call, or from before kinds.
    kind: text('kind'),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    costUsd: doublePrecision('cost_usd').notNull(),
    factIds: jsonb('fact_ids').$type<string[]>().notNull().default([]),
    privateSent: integer('private_sent').notNull().default(0),
    // How many notes and cards from connected sources went with the call.
    itemsSent: integer('items_sent').notNull().default(0),
    // The web: counts, and every query and address in order, so the owner can see exactly what left for the web.
    webSearches: integer('web_searches').notNull().default(0),
    webFetches: integer('web_fetches').notNull().default(0),
    webLog: jsonb('web_log').$type<{ kind: 'search' | 'fetch'; text: string }[]>().notNull().default([]),
    // Outside tools: every call she made, in order. `ran` is false for one that was only proposed and waits for Confirm.
    toolLog: jsonb('tool_log').$type<{ server: string; tool: string; ran: boolean }[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index('model_calls_user_idx').on(t.userId, t.createdAt)],
);

// Uploaded files. The bytes live on disk under FILES_DIR; the text she could read from them lives here.
export const files = pgTable(
  'files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    // Extracted text, after the filter layer. Null when the file type cannot be read yet (images, for example).
    text: text('text'),
    // When it was last read for things worth remembering. Only ever at the owner's asking.
    learnedAt: timestamp('learned_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('files_user_idx').on(t.userId, t.createdAt)],
);

// Connected sources (an Obsidian vault, Trello). Read-only: she pulls from them and never writes back.
export const connectors = pgTable('connectors', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  // 'board' is her own board in this app: made for the owner when the first board is, never synced, and not shown under Connections.
  kind: text('kind', { enum: ['obsidian', 'trello', 'gcal', 'gmail', 'board'] }).notNull(),
  name: text('name').notNull(),
  // `write` is true once the owner has granted this connection permission to change things, not only read.
  config: jsonb('config').$type<{ boards?: { id: string; name: string }[]; write?: boolean; /** The owner let her read new items from here each night for things worth remembering. */ learn?: boolean; /** Gmail: the wider permission to file mail was granted too. */ modify?: boolean }>().notNull().default({}),
  // Keys and tokens, encrypted with the server's secrets key. Never returned by the API.
  secret: text('secret'),
  // What everything from this source is tagged unless the filter layer finds a reason to mark it private.
  defaultSensitivity: text('default_sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: createdAt(),
});

// The owner's choices for each MCP server named in the environment. The address and token are never stored here.
// Instructions the owner wrote for one kind of request. She sees each one's name and description with every
// message and loads the body only when a message needs it.
export const skills = pgTable(
  'skills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    body: text('body').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('skills_user_name').on(t.userId, t.name)],
);

export const mcpServers = pgTable(
  'mcp_servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Tool name → what she may do with it. A tool not listed is off.
    tools: jsonb('tools').$type<Record<string, 'read' | 'ask'>>().notNull().default({}),
    // The owner says this server runs on their own machines, so it may be used in a reply that includes private memories.
    trusted: boolean('trusted').notNull().default(false),
    // The owner says what this server returns is private (bank figures, health records): a reply that used it is kept
    // from the memory extractor, and anything remembered from that turn is private.
    private: boolean('private').notNull().default(false),
    // Set for a server the owner added from the web app; null for one named in the environment (MCP_SERVERS).
    url: text('url'),
    // The bearer token for a server added from the web app, encrypted like a memory. Never sent back to a client.
    token: sealedText('token'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('mcp_servers_user_name').on(t.userId, t.name)],
);

// What the connectors brought in: notes and cards, after the filter layer.
export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectorId: uuid('connector_id')
      .notNull()
      .references(() => connectors.id, { onDelete: 'cascade' }),
    // The source's own id: a note's path in the vault, a card's Trello id.
    externalId: text('external_id').notNull(),
    kind: text('kind', { enum: ['note', 'card', 'event', 'email'] }).notNull(),
    // Title and text are stored encrypted when the item is private; `terms` then lets it still be found by word.
    title: maybeSealedText('title').notNull(),
    text: maybeSealedText('text').notNull(),
    // Keyed hashes of the words of a private item (see blindTerms). Null for a normal item, which is searched as text.
    terms: text('terms').array(),
    url: text('url'),
    place: text('place').notNull().default(''),
    sensitivity: text('sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    done: boolean('done').notNull().default(false),
    sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true }).notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    // When it was last read for things worth remembering; read again only if the source changed since.
    learnedAt: timestamp('learned_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('items_source_idx').on(t.connectorId, t.externalId), index('items_user_idx').on(t.userId, t.sourceUpdatedAt), index('items_terms_idx').using('gin', t.terms)],
);

// The Atlas: people, projects, topics, places and organisations, and what mentions them.
export const entities = pgTable(
  'entities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The name with case and punctuation removed; one entity per key.
    key: text('key').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['person', 'project', 'topic', 'place', 'org'] }).notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    // Where it came from: a memory's subject, a connected source, the model, or the owner.
    source: text('source', { enum: ['memory', 'source', 'model', 'owner'] }).notNull(),
    // Taken off the map by the owner. Kept so a rebuild does not bring it back.
    hidden: boolean('hidden').notNull().default(false),
    // The owner's standing word: private memories and notes that name this may be sent when relevant, without asking each time.
    alwaysAllow: boolean('always_allow').notNull().default(false),
    // Ids of entities the owner said are a different thing, so the pair is not offered as a duplicate again.
    distinctFrom: jsonb('distinct_from').$type<string[]>().notNull().default([]),
    // Where the owner put it on the map, as a share of the map's width and height. Null: the layout decides.
    pinX: doublePrecision('pin_x'),
    pinY: doublePrecision('pin_y'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('entities_key_idx').on(t.userId, t.key)],
);

// Which memories and connected items mention which entity. Rebuilt on the server; nothing here leaves it.
export const entityLinks = pgTable(
  'entity_links',
  {
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    targetKind: text('target_kind', { enum: ['fact', 'item'] }).notNull(),
    targetId: uuid('target_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.entityId, t.targetKind, t.targetId] }), index('entity_links_target_idx').on(t.targetId)],
);

// Her own task list: what the owner asked to be reminded of or wants done.
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Stored encrypted (see atrest.ts); read back as plain text.
    text: sealedText('text').notNull(),
    sensitivity: text('sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    // Due on a day rather than at a time: dueAt is then that day's midnight where the owner was.
    allDay: boolean('all_day').notNull().default(false),
    remindAt: timestamp('remind_at', { withTimezone: true }),
    repeat: text('repeat', { enum: ['none', 'daily', 'weekly', 'monthly'] }).notNull().default('none'),
    state: text('state', { enum: ['open', 'done', 'dropped'] }).notNull().default('open'),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
    source: text('source', { enum: ['chat', 'hand'] }).notNull(),
    sourceMessageId: uuid('source_message_id').references(() => messages.id, { onDelete: 'set null' }),
    // The last time it was finished. A repeating task stays open and moves on to its next time.
    doneAt: timestamp('done_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('tasks_user_state').on(t.userId, t.state, t.dueAt)],
);

// Things she brings up without being asked: the morning brief, the weekly review, a card coming due, an event about to start.
export const nudges = pgTable(
  'nudges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['brief', 'review', 'due', 'event', 'notice'] }).notNull(),
    title: text('title').notNull(),
    text: text('text').notNull().default(''),
    // Says what this nudge is about, so the same thing is never raised twice.
    dedupeKey: text('dedupe_key').notNull(),
    // The owner's local date when it was raised, for the daily cap.
    day: text('day').notNull(),
    // The reply in the Stream that a brief or review produced.
    messageId: uuid('message_id'),
    itemId: uuid('item_id'),
    // For a reminder from her own task list.
    taskId: uuid('task_id'),
    createdAt: createdAt(),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('nudges_user_key').on(t.userId, t.dedupeKey), index('nudges_user_created').on(t.userId, t.createdAt)],
);

// The owner's browsers that asked to be notified. The keys let this server encrypt a notification for that browser alone.
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  userAgent: text('user_agent'),
  createdAt: createdAt(),
});

// The owner's phones that asked to be notified. The token is the address Apple gave that install of the app.
export const pushDevices = pgTable('push_devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  sandbox: boolean('sandbox').notNull().default(false),
  createdAt: createdAt(),
});

// Something she does again and again at a set time. Each run is an errand; the results collect in one conversation.
export const routines = pgTable(
  'routines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    cadence: text('cadence', { enum: ['daily', 'weekdays', 'weekly'] }).notNull(),
    // For a weekly one: 0 is Sunday.
    weekday: integer('weekday'),
    // "HH:MM" where the owner is.
    at: text('at').notNull(),
    // True reads the web, false works with the owner's own things; null leaves it to her each time.
    web: boolean('web'),
    // Offered on a reply and not yet saved, or saved.
    status: text('status', { enum: ['offered', 'saved'] }).notNull(),
    enabled: boolean('enabled').notNull().default(true),
    // The reply that offered it.
    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
    // Where its results collect. A deleted conversation is replaced at the next run.
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    // The owner's date it last ran or was skipped on, so it happens once a day.
    lastRunDay: text('last_run_day'),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    problem: text('problem'),
    createdAt: createdAt(),
  },
  (t) => [index('routines_user').on(t.userId, t.status)],
);

// Something she works on in the background. Its card sits on one reply; the finished result is a later reply.
// What was asked is the owner's message itself, so it is not kept a second time here.
export const errands = pgTable(
  'errands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    // The owner's message that asked for it.
    requestMessageId: uuid('request_message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    // The reply that offered it or said it had started.
    messageId: uuid('message_id')
      .notNull()
      .unique()
      .references(() => messages.id, { onDelete: 'cascade' }),
    resultMessageId: uuid('result_message_id').references(() => messages.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['offered', 'queued', 'running', 'done', 'failed', 'stopped'] }).notNull(),
    // The owner's own choice about the web for it; null leaves it to her.
    webAsked: boolean('web_asked'),
    // Whether it did read the web, settled when it starts.
    web: boolean('web'),
    steps: jsonb('steps').$type<{ at: string; text: string }[]>().notNull().default([]),
    problem: text('problem'),
    // How many times it has been started. One cut off by a restart is started over, once.
    attempts: integer('attempts').notNull().default(0),
    // The routine it is a run of, or that now repeats it.
    routineId: uuid('routine_id').references(() => routines.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('errands_user_status').on(t.userId, t.status)],
);

// A standing permission: one narrow kind of change the owner said she may make without asking first.
// Made only from a card they confirmed, and never for anything that cannot be taken back.
export const allowances = pgTable(
  'allowances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    // What exactly is covered, as a key: one Trello list, one outside tool, the calendar.
    scope: text('scope').notNull(),
    // The same in words, as it was shown on the button.
    label: text('label').notNull(),
    uses: integer('uses').notNull().default(0),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('allowances_user_scope').on(t.userId, t.kind, t.scope)],
);

// Something she proposed to do in the outside world. It does nothing until the owner confirms it,
// unless a standing permission of theirs covers it.
export const actions = pgTable(
  'actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The reply that proposed it.
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['create_event', 'update_event', 'create_card', 'update_card', 'draft_email', 'send_email', 'update_email', 'use_tool', 'save_skill'] }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    // Where it will go, in words the owner can check: "Work › Doing", "Your calendar".
    target: text('target').notNull().default(''),
    // For a card: the list it was resolved to when proposed.
    targetId: text('target_id'),
    status: text('status', { enum: ['proposed', 'running', 'done', 'cancelled', 'failed'] }).notNull().default('proposed'),
    resultUrl: text('result_url'),
    // What an outside tool answered when it was run, cut to a length worth keeping.
    result: text('result'),
    error: text('error'),
    // What a standing permission for this would cover, worked out when it was proposed. Null: it must always be asked.
    scope: text('scope'),
    scopeLabel: text('scope_label'),
    // True when it ran without a card, under a standing permission.
    auto: boolean('auto').notNull().default(false),
    // The standing permission it ran under, or that confirming it created.
    allowanceId: uuid('allowance_id').references(() => allowances.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [index('actions_message').on(t.messageId)],
);

// Conclusions she drew from memory that the owner said were wrong. Inferences themselves are worked out fresh
// each time from the memories, so only the refusals need keeping: a refused one is never drawn again.
export const inferenceRejections = pgTable(
  'inference_rejections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    // What it said when it was refused, so the list of refusals can be read.
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('inference_rejections_user_key').on(t.userId, t.key)],
);

// Tidying memory: sets of memories that say the same thing, could be said in fewer words, or disagree. Found at
// night; nothing changes until the owner accepts one. Decided ones are kept so the same set is not raised again.
export const memorySuggestions = pgTable(
  'memory_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The ids of the memories in the set, sorted and joined.
    key: text('key').notNull(),
    // "learn": a new memory found in a file or a connected source. It has no memories in its set yet.
    kind: text('kind', { enum: ['merge', 'condense', 'conflict', 'learn'] }).notNull(),
    factIds: jsonb('fact_ids').$type<string[]>().notNull(),
    // The one memory that would replace them. Empty for a conflict, where the owner picks which is true.
    text: text('text').notNull().default(''),
    // "rule": the same words, settled on this server. "model": a model read the set (normal memories only).
    foundBy: text('found_by', { enum: ['rule', 'model'] }).notNull(),
    // For "learn": who the new memory is about, its tag, where it was found and the words it rests on.
    subject: text('subject').notNull().default('You'),
    sensitivity: text('sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
    source: jsonb('source').$type<{ kind: 'file' | 'note' | 'card' | 'event' | 'email'; id: string; title: string; from: string }>(),
    quote: text('quote').notNull().default(''),
    status: text('status', { enum: ['open', 'accepted', 'dismissed'] }).notNull().default('open'),
    // What accepting it did, so it can be undone: the memory that was kept and what it said before.
    applied: jsonb('applied').$type<{ keptId: string; previousText: string; removedIds: string[] }>(),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('memory_suggestions_key_idx').on(t.userId, t.key), index('memory_suggestions_open_idx').on(t.userId, t.status)],
);

// Search by meaning: one vector per normal memory and normal item, made by an embeddings service. Kept apart from
// the things themselves so reading a memory never drags 1,536 numbers along. A private memory or item never has a
// row here: making one would mean sending its text out.
export const embeddings = pgTable(
  'embeddings',
  {
    targetKind: text('target_kind', { enum: ['fact', 'item'] }).notNull(),
    targetId: uuid('target_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    embedding: vector('embedding', { dimensions: 1536 }).notNull(),
    embeddedAt: timestamp('embedded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.targetKind, t.targetId] }), index('embeddings_user_idx').on(t.userId, t.targetKind)],
);

// The owner's own boards: lists of cards kept in this app. Each open card is also written to `items`, so she finds
// it, mentions it when it is due and links it in the Atlas the same way as a card from a connected source.
export const boards = pgTable(
  'boards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('boards_user_idx').on(t.userId, t.position)],
);

export const boardLists = pgTable(
  'board_lists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    // Cards on this list count as finished: they are not raised when due and are left out of what is open.
    done: boolean('done').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('board_lists_board_idx').on(t.boardId, t.position)],
);

export const boardCards = pgTable(
  'board_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    listId: uuid('list_id')
      .notNull()
      .references(() => boardLists.id, { onDelete: 'cascade' }),
    // Stored encrypted (see atrest.ts); read back as plain text.
    title: sealedText('title').notNull(),
    notes: sealedText('notes').notNull(),
    // The checklist as JSON, `[{ "text": "…", "done": false }]`, encrypted like the rest.
    checklist: sealedText('checklist').notNull(),
    sensitivity: text('sensitivity', { enum: ['normal', 'private'] }).notNull().default('normal'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    // Due on a day rather than at a time: dueAt is then that day's midnight where the owner was.
    allDay: boolean('all_day').notNull().default(false),
    position: integer('position').notNull().default(0),
    // Who made it: the owner by hand, or she did in a conversation.
    source: text('source', { enum: ['hand', 'chat'] }).notNull().default('hand'),
    // The message it was added from, so a private card stays visible to her in that conversation.
    sourceMessageId: uuid('source_message_id').references(() => messages.id, { onDelete: 'set null' }),
    // Set when the card is put away. It stays until the owner deletes it, and can be brought back.
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('board_cards_list_idx').on(t.listId, t.position), index('board_cards_user_idx').on(t.userId)],
);
