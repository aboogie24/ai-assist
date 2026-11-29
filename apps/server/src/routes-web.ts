import type { WebSettings } from '@ai-assist/core';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { users } from './db/schema.ts';
import type { Ctx, UserRow } from './http.ts';
import { blockedDomains } from './web.ts';

/** Me → Connections: whether she may search the web and read pages. Off until the owner turns it on. */
export function webRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const settings = (u: UserRow): WebSettings => ({ enabled: u.webAccess, available: Boolean(ctx.provider), maxUses: env.webMaxUses, blockedDomains: blockedDomains(env.webBlockedDomains) });

  app.get('/web', async (req): Promise<WebSettings> => settings(await ctx.requireUser(req)));

  app.put('/web', async (req): Promise<WebSettings> => {
    const user = await ctx.requireUser(req);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const [row] = await db.update(users).set({ webAccess: enabled }).where(eq(users.id, user.id)).returning();
    return settings(row!);
  });
}
