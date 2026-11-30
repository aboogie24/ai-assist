import type { OwnerProfile } from '@ai-assist/core';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { users } from './db/schema.ts';
import type { Ctx, UserRow } from './http.ts';
import { PROFILE_LIMIT } from './persona.ts';

/** Me → Nefertiti: what the owner wants her to be for, who they are, and how to work with them. Sent with every message. */
export function profileRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const profile = (u: UserRow): OwnerProfile => ({ mission: u.mission, about: u.aboutOwner, style: u.workStyle, limit: PROFILE_LIMIT });
  const words = z.string().max(PROFILE_LIMIT).transform((s) => s.trim());
  const Patch = z.object({ mission: words.optional(), about: words.optional(), style: words.optional() }).strict();

  app.get('/profile', async (req): Promise<OwnerProfile> => profile(await ctx.requireUser(req)));

  app.put('/profile', async (req): Promise<OwnerProfile> => {
    const user = await ctx.requireUser(req);
    const patch = Patch.parse(req.body);
    const [row] = await db
      .update(users)
      .set({ mission: patch.mission ?? user.mission, aboutOwner: patch.about ?? user.aboutOwner, workStyle: patch.style ?? user.workStyle })
      .where(eq(users.id, user.id))
      .returning();
    return profile(row!);
  });
}
