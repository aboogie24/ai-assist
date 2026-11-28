import { buildApp } from './app.ts';
import { connect, runMigrations } from './db/index.ts';
import { env } from './env.ts';

await runMigrations(env.databaseUrl);
const { db, sql } = connect(env.databaseUrl);
const app = await buildApp({ db, sql, env });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await sql.end();
    process.exit(0);
  });
}

await app.listen({ port: env.port, host: env.host });
