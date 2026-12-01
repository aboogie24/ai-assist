import { SKILL_LIMITS, SkillInput, type SkillsPage } from '@ai-assist/core';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { skills } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { loadedSkill, SKILL_TOOL, skillsBlock, skillTool, slashSkill } from './skills.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    async forReply(userId, text, onStep) {
      const on = (await rows(userId)).filter((r) => r.enabled);
      if (on.length === 0) return null;
      const used: string[] = [];
      const forced = slashSkill(text, on);
      if (forced) used.push(forced.skill.name);
      return {
        forced,
        tool: skillTool(on),
        prompt: skillsBlock(on),
        async onTool(call) {
          if (call.name !== SKILL_TOOL) return null;
          const name = call.input && typeof call.input === 'object' ? String((call.input as { name?: unknown }).name ?? '') : '';
          const skill = on.find((s) => s.name === name);
          if (!skill) return { text: `There is no skill called "${name}". The ones you have: ${on.map((s) => s.name).join(', ')}.`, isError: true };
          if (!used.includes(skill.name)) {
            used.push(skill.name);
            onStep?.(skill.name);
          }
          return { text: loadedSkill(skill) };
        },
        used: () => used,
      };
    },
  };
}
