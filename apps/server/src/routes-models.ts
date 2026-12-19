import type { ModelSettings } from '@ai-assist/core';
import { chatModels, PRICES, readChoices, vendorOf, type RouteTable } from '@ai-assist/router';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { users } from './db/schema.ts';
import { HttpError, type Ctx, type UserRow } from './http.ts';

/** Me → Models: which model answers each class of message, and each kind of work. */
export function modelRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  // What can be chosen: the models the ledger can price from the vendors this server has a key for, the local
  // models, any the server's own settings name, and any already chosen (so a local server that is down for a
  // moment does not make the rest unsaveable).
  const named = [...Object.values(env.models), ...Object.values(env.routes as RouteTable).flatMap((row) => Object.values(row ?? {}))].map((c) => c.model);
  const kindsOf = (table: RouteTable) => ({ private: table.private, pictures: table.pictures, code: table.code, writing: table.writing });
  const allowedFor = async (u: UserRow): Promise<string[]> => {
    const mine = [...Object.values(u.modelChoices.classes ?? {}), ...Object.values(u.modelChoices.kinds ?? {}).flatMap((row) => Object.values(row ?? {}))].map((c) => c.model);
    return [...new Set([...chatModels(ctx.vendors), ...(await ctx.localModels()), ...named, ...mine])];
  };
  const settings = async (u: UserRow): Promise<ModelSettings> => ({
    available: (await allowedFor(u)).map((id) => ({ id, input: PRICES[id]?.input ?? 0, output: PRICES[id]?.output ?? 0, ...(vendorOf(id) === 'local' ? { local: true } : {}) })),
    server: { classes: env.models, kinds: kindsOf(env.routes) },
    chosen: { classes: u.modelChoices.classes ?? {}, kinds: kindsOf(u.modelChoices.kinds ?? {}) },
  });

  app.get('/models', async (req): Promise<ModelSettings> => settings(await ctx.requireUser(req)));

  app.put('/models', async (req): Promise<ModelSettings> => {
    const user = await ctx.requireUser(req);
    const chosen = readChoices(req.body, await allowedFor(user));
    if (!chosen) throw new HttpError(400, 'bad_models', 'That is not a model, class or kind of work this server knows.');
    const [row] = await db.update(users).set({ modelChoices: chosen }).where(eq(users.id, user.id)).returning();
    return settings(row!);
  });
}
