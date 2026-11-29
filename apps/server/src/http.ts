import type { Provider } from '@ai-assist/router';
import type { FastifyRequest } from 'fastify';
import type { Db, Sql } from './db/index.ts';
import type { users } from './db/schema.ts';
import type { Env } from './env.ts';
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
  requireUser(req: FastifyRequest): Promise<UserRow>;
}
