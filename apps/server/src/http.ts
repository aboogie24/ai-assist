import type { Provider } from '@ai-assist/router';
import type { FastifyRequest } from 'fastify';
import type { Db, Sql } from './db/index.ts';
import type { users } from './db/schema.ts';
import type { Env } from './env.ts';
import type { createTrello } from './connectors.ts';
import type { GoogleClient } from './google.ts';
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
  push: PushSender;
  /** Sends a notification to every browser the owner subscribed. Never throws; returns how many accepted it. */
  notify(userId: string, message: PushMessage): Promise<number>;
  requireUser(req: FastifyRequest): Promise<UserRow>;
}
