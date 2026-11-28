import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.ts';

export function connect(url: string) {
  const sql = postgres(url, { max: 10, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return { sql, db };
}
export type Db = ReturnType<typeof connect>['db'];
export type Sql = ReturnType<typeof connect>['sql'];

export async function runMigrations(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    // pgvector is needed from Phase 1 (memory). Enable it now so a wrong database image fails early and loudly.
    await sql`create extension if not exists vector`;
    await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  } finally {
    await sql.end();
  }
}
