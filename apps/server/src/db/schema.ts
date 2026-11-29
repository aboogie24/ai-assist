import { doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

// Single owner today. Tables keep a user id so more accounts can be added later.
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  // The stock voice she speaks in. Null until one is chosen under Me.
  voiceId: text('voice_id'),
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
    withheldPrivate: integer('withheld_private').notNull().default(0),
    // Uploaded files the owner attached to this message.
    fileIds: jsonb('file_ids').$type<string[]>().notNull().default([]),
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
    text: text('text').notNull(),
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
  previousText: text('previous_text'),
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
    purpose: text('purpose', { enum: ['chat', 'classify', 'extract', 'transcribe', 'speak'] }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    taskClass: text('task_class', { enum: ['deep', 'general', 'quick'] }),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    costUsd: doublePrecision('cost_usd').notNull(),
    factIds: jsonb('fact_ids').$type<string[]>().notNull().default([]),
    privateSent: integer('private_sent').notNull().default(0),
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
    createdAt: createdAt(),
  },
  (t) => [index('files_user_idx').on(t.userId, t.createdAt)],
);
