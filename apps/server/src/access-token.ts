import { and, eq, isNull } from 'drizzle-orm';
import { hashToken } from './auth.ts';
import { connect } from './db/index.ts';
import { accessTokens, users } from './db/schema.ts';
import { env } from './env.ts';
import { newAccessToken, SERVED_TOOLS, tokenNameProblem } from './mcp-serve.ts';

// Access tokens for the MCP endpoint (POST /serve/mcp): what another assistant sends to read the owner's tasks, board,
// routines and memories. A token only reads, and never anything marked private. As with set-password, whoever can run
// a command on the server is the one who can do this. Run it inside the server's container:
//   pnpm --filter @ai-assist/server access-token create "Hermes"
//   pnpm --filter @ai-assist/server access-token list
//   pnpm --filter @ai-assist/server access-token revoke "Hermes"
// `create` shows the token once. Only a hash of it is kept, so it cannot be shown again: make a new one instead.

const [command, ...rest] = process.argv.slice(2);
const name = rest.join(' ').trim();
const USAGE = 'Use: access-token create "<name>" | access-token list | access-token revoke "<name>"';

const { db, sql } = connect(env.databaseUrl);
try {
  const owners = await db.select({ id: users.id, name: users.name }).from(users);
  if (owners.length === 0) throw new Error('This server has no owner yet. Open the web app and set it up there.');
  if (owners.length > 1) throw new Error('This server has more than one account, which this command does not handle.');
  const owner = owners[0]!;
  const live = and(eq(accessTokens.userId, owner.id), isNull(accessTokens.revokedAt));

  if (command === 'create') {
    const problem = tokenNameProblem(name);
    if (problem) throw new Error(problem);
    const same = await db.select({ id: accessTokens.id }).from(accessTokens).where(and(live, eq(accessTokens.name, name)));
    if (same.length) throw new Error(`There is already a token called "${name}". Revoke it first, or use another name.`);
    const token = newAccessToken();
    await db.insert(accessTokens).values({ userId: owner.id, name, tokenHash: hashToken(token) });
    console.log(`An access token for "${name}". It can read ${owner.name}'s ${SERVED_TOOLS.length} tools (${SERVED_TOOLS.join(', ')}) and change nothing.`);
    console.log('It is shown this once and cannot be shown again. Put it in the other assistant\'s settings, not in a file that is shared:\n');
    console.log(`  ${token}\n`);
    console.log('The other assistant sends it to this server at /api/serve/mcp as "Authorization: Bearer <token>".');
  } else if (command === 'list') {
    const rows = await db.select().from(accessTokens).where(eq(accessTokens.userId, owner.id)).orderBy(accessTokens.createdAt);
    if (!rows.length) console.log('There are no access tokens.');
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : 'never');
    for (const r of rows) console.log(`${r.revokedAt ? 'revoked' : 'live   '}  ${r.name}  (made ${day(r.createdAt)}, last used ${day(r.lastUsedAt)}${r.revokedAt ? `, revoked ${day(r.revokedAt)}` : ''})`);
  } else if (command === 'revoke') {
    if (!name) throw new Error(USAGE);
    const gone = await db.update(accessTokens).set({ revokedAt: new Date() }).where(and(live, eq(accessTokens.name, name))).returning({ id: accessTokens.id });
    if (!gone.length) throw new Error(`There is no live token called "${name}". Nothing was changed.`);
    console.log(`"${name}" no longer works.`);
  } else throw new Error(USAGE);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
