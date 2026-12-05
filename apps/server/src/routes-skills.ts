import { SKILL_LIMITS, SkillInput, type SkillsImport, type SkillsPage } from '@ai-assist/core';
import { and, asc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { skills } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { SkillPayload } from './actions.ts';
import { SourceError } from './connectors.ts';
import { loadedSkill, SAVE_BLOCK, SAVE_TOOL, saveTool, SKILL_TOOL, skillsBlock, skillTool, slashSkill } from './skills.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ImportBody = z.object({ skills: z.array(SkillInput).min(1).max(100), replace: z.boolean().default(false) }).strict();

/** Me → Skills: the owner writes them, switches them on and off, and she loads one when a message needs it. */
export function skillRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const rows = (userId: string) => db.select().from(skills).where(eq(skills.userId, userId)).orderBy(asc(skills.name));

  async function page(userId: string): Promise<SkillsPage> {
    return {
      skills: (await rows(userId)).map((r) => ({ id: r.id, name: r.name, description: r.description, body: r.body, enabled: r.enabled, updatedAt: r.updatedAt.toISOString() })),
      limits: { ...SKILL_LIMITS },
    };
  }
  async function nameFree(userId: string, name: string, exceptId?: string) {
    const [taken] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.userId, userId), eq(skills.name, name), ...(exceptId ? [ne(skills.id, exceptId)] : [])))
      .limit(1);
    if (taken) throw new HttpError(409, 'name_taken', `You already have a skill called ${name}.`);
  }

  app.get('/skills', async (req): Promise<SkillsPage> => page((await ctx.requireUser(req)).id));

  app.post('/skills', async (req): Promise<SkillsPage> => {
    const user = await ctx.requireUser(req);
    const input = SkillInput.parse(req.body);
    if ((await rows(user.id)).length >= SKILL_LIMITS.count) throw new HttpError(400, 'too_many', `You can keep up to ${SKILL_LIMITS.count} skills. Remove one first.`);
    await nameFree(user.id, input.name);
    await db.insert(skills).values({ userId: user.id, ...input });
    return page(user.id);
  });

  // Skills read from a file the owner chose. All of it happens or none of it does.
  app.post('/skills/import', async (req): Promise<SkillsImport> => {
    const user = await ctx.requireUser(req);
    const input = ImportBody.parse(req.body);
    const have = new Map((await rows(user.id)).map((r) => [r.name, r]));
    const imported = { added: [] as string[], replaced: [] as string[], skipped: [] as string[] };
    const seen = new Set<string>();
    const todo = input.skills.filter((s) => {
      if (seen.has(s.name)) return false;
      seen.add(s.name);
      if (have.has(s.name) && !input.replace) {
        imported.skipped.push(s.name);
        return false;
      }
      return true;
    });
    const fresh = todo.filter((s) => !have.has(s.name)).length;
    if (have.size + fresh > SKILL_LIMITS.count) {
      const room = Math.max(0, SKILL_LIMITS.count - have.size);
      throw new HttpError(400, 'too_many', `You can keep up to ${SKILL_LIMITS.count} skills. This would add ${fresh} and there is room for ${room}. Nothing was imported.`);
    }
    await db.transaction(async (tx) => {
      for (const s of todo) {
        const old = have.get(s.name);
        if (old) {
          await tx.update(skills).set({ description: s.description, body: s.body, enabled: s.enabled, updatedAt: new Date() }).where(eq(skills.id, old.id));
          imported.replaced.push(s.name);
        } else {
          await tx.insert(skills).values({ userId: user.id, ...s });
          imported.added.push(s.name);
        }
      }
    });
    return { ...(await page(user.id)), imported };
  });

  app.put<{ Params: { id: string } }>('/skills/:id', async (req): Promise<SkillsPage> => {
    const user = await ctx.requireUser(req);
    if (!UUID.test(req.params.id)) throw new HttpError(404, 'not_found', 'No such skill.');
    const patch = SkillInput.partial().strict().parse(req.body);
    const [row] = await db.select().from(skills).where(and(eq(skills.userId, user.id), eq(skills.id, req.params.id))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such skill.');
    if (patch.name && patch.name !== row.name) await nameFree(user.id, patch.name, row.id);
    // `enabled` has a default in the input shape, so it is only applied when it was actually sent.
    const sent = (req.body ?? {}) as Record<string, unknown>;
    await db
      .update(skills)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.body !== undefined ? { body: patch.body } : {}),
        ...('enabled' in sent && patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(skills.id, row.id));
    return page(user.id);
  });

  app.delete<{ Params: { id: string } }>('/skills/:id', async (req): Promise<SkillsPage> => {
    const user = await ctx.requireUser(req);
    if (!UUID.test(req.params.id)) throw new HttpError(404, 'not_found', 'No such skill.');
    await db.delete(skills).where(and(eq(skills.userId, user.id), eq(skills.id, req.params.id)));
    return page(user.id);
  });

  ctx.skills = {
    async forReply(userId, text, opts) {
      const on = (await rows(userId)).filter((r) => r.enabled);
      if (on.length === 0 && !opts.canSave) return null;
      const used: string[] = [];
      let proposal: SkillPayload | null = null;
      const forced = slashSkill(text, on);
      if (forced) used.push(forced.skill.name);
      return {
        forced,
        tools: [...(on.length ? [skillTool(on)] : []), ...(opts.canSave ? [saveTool] : [])],
        prompt: [skillsBlock(on), opts.canSave ? SAVE_BLOCK : ''].filter(Boolean).join('\n\n'),
        async onTool(call) {
          if (call.name === SAVE_TOOL) {
            if (!opts.canSave) return { text: 'Not saved: skills cannot be saved from this kind of reply.', isError: true };
            if (proposal) return { text: 'Not saved: only one skill can be put to the owner in a reply.', isError: true };
            const read = SkillPayload.safeParse(call.input);
            if (!read.success) return { text: `Not saved: ${read.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ').slice(0, 400)}. A name is lower-case letters, digits and dashes; "when to use" is at most ${SKILL_LIMITS.description} characters and the instructions at most ${SKILL_LIMITS.body}.`, isError: true };
            proposal = read.data;
            return { text: 'Not saved yet. The owner has been shown a card with exactly this skill and must press Confirm. Tell them what you are proposing; do not say it is saved.' };
          }
          if (call.name !== SKILL_TOOL) return null;
          const name = call.input && typeof call.input === 'object' ? String((call.input as { name?: unknown }).name ?? '') : '';
          const skill = on.find((s) => s.name === name);
          if (!skill) return { text: `There is no skill called "${name}". The ones you have: ${on.map((s) => s.name).join(', ')}.`, isError: true };
          if (!used.includes(skill.name)) {
            used.push(skill.name);
            opts.onStep?.(skill.name);
          }
          return { text: loadedSkill(skill) };
        },
        proposed: () => proposal,
        used: () => used,
      };
    },

    async save(userId, payload) {
      const all = await rows(userId);
      const existing = all.find((r) => r.name === payload.name);
      if (existing) {
        await db.update(skills).set({ description: payload.description, body: payload.body, enabled: true, updatedAt: new Date() }).where(eq(skills.id, existing.id));
        return { text: `Saved over your skill /${payload.name}. It is on.` };
      }
      if (all.length >= SKILL_LIMITS.count) throw new SourceError(`You already have ${SKILL_LIMITS.count} skills, the most I keep. Remove one under Me → Skills and ask me again.`);
      await db.insert(skills).values({ userId, ...payload });
      return { text: `Saved as /${payload.name}. It is on, and you can edit it under Me → Skills.` };
    },

    async exists(userId, name) {
      return (await rows(userId)).some((r) => r.name === name);
    },
  };
}
