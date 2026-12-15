import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSkillsFile, SKILL_LIMITS, type SkillEntry } from '@ai-assist/core';
import { eq } from 'drizzle-orm';
import type { Db } from './db/index.ts';
import { skills, users } from './db/schema.ts';

// Starter skills: the SKILL.md files in apps/server/starter-skills. Every account is given each one once, switched
// on. After that it is the owner's: they can edit it, switch it off or remove it, and it never comes back.

const DIR = fileURLToPath(new URL('../starter-skills/', import.meta.url));

/** Reads the starter files. One that does not fit the app's limits stops the server, so a bad file is never shipped quietly. */
export function readStarters(dir = DIR): SkillEntry[] {
  const found: SkillEntry[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort()) {
    const { skills: read, problems } = readSkillsFile(readFileSync(`${dir}/${file}`, 'utf8'));
    if (problems.length || read.length !== 1) throw new Error(`Starter skill ${file} cannot be used: ${problems.join(' ') || 'it holds no skill.'}`);
    if (found.some((s) => s.name === read[0]!.name)) throw new Error(`Starter skill ${file} repeats the name ${read[0]!.name}.`);
    found.push(read[0]!);
  }
  return found;
}

export const STARTER_SKILLS = readStarters();

/**
 * Which starters an account gets now. One it was offered before is left alone, whatever became of it. One whose
 * name the owner already uses is not added, and counts as offered: their own skill wins. One there is no room
 * for waits for a later start.
 */
export function startersToGive(starters: SkillEntry[], offered: string[], have: string[], limit: number = SKILL_LIMITS.count): { add: SkillEntry[]; offered: string[] } {
  const add: SkillEntry[] = [];
  const now = [...offered];
  for (const s of starters) {
    if (now.includes(s.name)) continue;
    if (have.includes(s.name)) now.push(s.name);
    else if (have.length + add.length < limit) {
      add.push(s);
      now.push(s.name);
    }
  }
  return { add, offered: now };
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Gives one account the starters it has not been offered. Call it inside a transaction when one is open. Returns the names added. */
export async function giveStarters(db: Db | Tx, userId: string, starters = STARTER_SKILLS): Promise<string[]> {
  if (starters.length === 0) return [];
  return db.transaction(async (tx) => {
    // The row is held, so two servers starting together do not both add.
    const [user] = await tx.select({ offered: users.starterSkills }).from(users).where(eq(users.id, userId)).for('update');
    if (!user) return [];
    const have = (await tx.select({ name: skills.name }).from(skills).where(eq(skills.userId, userId))).map((r) => r.name);
    const { add, offered } = startersToGive(starters, user.offered, have);
    if (offered.length === user.offered.length) return [];
    if (add.length) await tx.insert(skills).values(add.map((s) => ({ userId, name: s.name, description: s.description, body: s.body, enabled: true }))).onConflictDoNothing();
    await tx.update(users).set({ starterSkills: offered }).where(eq(users.id, userId));
    return add.map((s) => s.name);
  });
}

/** At start: every account gets the starters it has not been offered yet. */
export async function giveStartersToAll(db: Db, log: { info: (msg: string) => void }): Promise<void> {
  for (const { id } of await db.select({ id: users.id }).from(users)) {
    const added = await giveStarters(db, id);
    if (added.length) log.info(`Starter skills added to an account: ${added.join(', ')}`);
  }
}
