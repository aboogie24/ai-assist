import type { Provider } from '@ai-assist/router';
import type { FastifyRequest } from 'fastify';
import type { Db, Sql } from './db/index.ts';
import type { users } from './db/schema.ts';
import type { Env } from './env.ts';
import type { createTrello } from './connectors.ts';
import type { GoogleClient } from './google.ts';
import type { ActionKind, ActionPayload } from './actions.ts';
import type { PushMessage, PushSender } from './push.ts';
import type { SpeechProvider } from './voice.ts';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export type UserRow = typeof users.$inferSelect;

/** The only way anything is changed outside this server. Set up by the connections module, which holds the keys. */
export interface Writer {
  /** The actions the owner has given permission for, and the Trello boards a card can go to. */
  allowed(userId: string): Promise<{ kinds: ActionKind[]; boards: string[]; /** Things to tell her about permissions she lacks. */ more?: string[] }>;
  /** Where an action would go, worked out before the owner is asked. Throws a SourceError when it cannot be placed. */
  place(userId: string, kind: ActionKind, payload: ActionPayload): Promise<{ target: string; targetId: string | null }>;
  /** Does it. Called only from the confirm route. */
  run(userId: string, kind: ActionKind, payload: ActionPayload, targetId: string | null, timezone: string): Promise<{ url: string | null }>;
}

/** What every route module gets. */
export interface Ctx {
  db: Db;
  sql: Sql;
  env: Env;
  /** Null when no model is configured (no API key and not in mock mode). */
  provider: Provider | null;
  /** Null when voice is not set up. */
  speech: SpeechProvider | null;
  /** Replaces the real Trello client. Tests only. */
  trelloFactory?: typeof createTrello;
  /** Null when no Google OAuth client is configured. */
  google: GoogleClient | null;
  /** Null until the connections module has started. */
  writer: Writer | null;
  push: PushSender;
  /** Sends a notification to every browser the owner subscribed. Never throws; returns how many accepted it. */
  notify(userId: string, message: PushMessage): Promise<number>;
  requireUser(req: FastifyRequest): Promise<UserRow>;
}
