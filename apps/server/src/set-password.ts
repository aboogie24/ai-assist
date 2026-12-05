import { PASSWORD_MIN } from '@ai-assist/core';
import { eq } from 'drizzle-orm';
import { hashPassword } from './auth.ts';
import { connect } from './db/index.ts';
import { sessions, users } from './db/schema.ts';
import { env } from './env.ts';

// Sets a new password for the owner when the old one is forgotten. There is no reset by email: whoever can run a
// command on the server is the one who can do this. Run it inside the server's container, in a real terminal:
//   pnpm --filter @ai-assist/server set-password
// It asks for the new password twice without showing it, and signs every device out. Nothing else is changed.

/** Typed ahead of the question being asked: kept, so nothing typed or pasted is lost between the two prompts. */
let ahead = '';

/** Reads one line from the terminal without echoing it. */
function ask(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) return reject(new Error('Run this in a terminal, so the password can be typed without being shown or saved in a command.'));
    process.stdout.write(label);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    let typed = '';
    const done = (err?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.off('data', take);
      process.stdout.write('\n');
      if (err) reject(err);
      else resolve(typed);
    };
    const take = (chunk: string) => {
      ahead += chunk;
      while (ahead.length) {
        const ch = ahead[0]!;
        ahead = ahead.slice(1);
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003' || ch === '\u0004') return done(new Error('Cancelled. Nothing was changed.'));
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
        else if (ch >= ' ') typed += ch;
      }
    };
    input.on('data', take);
    // Anything already typed before this question was put.
    if (ahead.length) take('');
  });
}

const { db, sql } = connect(env.databaseUrl);
try {
  const owners = await db.select({ id: users.id, name: users.name }).from(users);
  if (owners.length === 0) throw new Error('This server has no owner yet. Open the web app and set it up there.');
  if (owners.length > 1) throw new Error('This server has more than one account, which this command does not handle.');
  const owner = owners[0]!;
  console.log(`Setting a new password for ${owner.name}. Every device will be signed out.`);
  const first = await ask(`New password (at least ${PASSWORD_MIN} characters): `);
  if (first.length < PASSWORD_MIN) throw new Error(`That is shorter than ${PASSWORD_MIN} characters. Nothing was changed.`);
  if (first.length > 200) throw new Error('That is longer than 200 characters. Nothing was changed.');
  const second = await ask('Again: ');
  if (first !== second) throw new Error('Those did not match. Nothing was changed.');
  const passwordHash = await hashPassword(first);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, owner.id));
    await tx.delete(sessions).where(eq(sessions.userId, owner.id));
  });
  console.log('Done. Sign in with the new password.');
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
