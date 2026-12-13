import { ALLOWANCE_LIMITS, type Action, type Allowance } from '@ai-assist/core';
import { and, desc, eq, lt, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PAYLOADS, SkillPayload } from './actions.ts';
import { isLapsed, toAllowance } from './allowances.ts';
import { SourceError } from './connectors.ts';
import { actions, allowances } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { toAction } from './store.ts';

/** A proposal is good for a day. After that the moment has passed, and she is asked again instead. */
const STALE_MS = 24 * 3_600_000;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const ConfirmBody = z.object({ always: z.boolean().optional() }).strict().optional();

/**
 * Confirming or cancelling something she proposed, and the standing permissions that let her skip the asking.
 * The runner here is the only thing that changes anything outside this server.
 */
export function actionRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  // Anything still marked running when the server starts was cut off mid-way; say so instead of leaving it spinning.
  void db
    .update(actions)
    .set({ status: 'failed', error: 'The server stopped while this was being done. Check whether it went through before asking again.' })
    .where(eq(actions.status, 'running'))
    .catch(() => {});

  async function find(userId: string, id: string) {
    if (!isUuid(id)) throw new HttpError(404, 'not_found', 'No such action.');
    const [row] = await db.select().from(actions).where(and(eq(actions.id, id), eq(actions.userId, userId))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such action.');
    return row;
  }

  ctx.doer = {
    async run(user, row, under) {
      // Claimed first, so a double click or a second device cannot run it twice.
      const claimed = await db
        .update(actions)
        .set({ status: 'running', decidedAt: new Date(), ...(under ? { auto: true, allowanceId: under.allowanceId } : {}) })
        .where(and(eq(actions.id, row.id), eq(actions.status, 'proposed')))
        .returning({ id: actions.id });
      if (claimed.length === 0) return null;
      try {
        if (!ctx.writer) throw new SourceError('Connections are still starting. Ask me again in a moment.');
        // Checked again on the way out: what is stored is what was shown, and it must still be well formed.
        const payload = PAYLOADS[row.kind].parse(row.payload);
        // An outside tool is run by the MCP module; everything else by the connections module.
        let url: string | null = null;
        let result: string | null = null;
        if (row.kind === 'save_skill') {
          if (!ctx.skills) throw new SourceError('Skills are not available.');
          result = (await ctx.skills.save(user.id, SkillPayload.parse(payload))).text;
        } else if ('tool' in payload) {
          if (!ctx.tools) throw new SourceError('No MCP server is connected any more.');
          result = (await ctx.tools.run(user.id, payload)).text.slice(0, 4000);
        } else {
          ({ url } = await ctx.writer.run(user.id, row.kind, payload, row.targetId, user.timezone));
        }
        if (under) await db.update(allowances).set({ uses: dsql`${allowances.uses} + 1`, lastUsedAt: new Date() }).where(eq(allowances.id, under.allowanceId));
        const [done] = await db.update(actions).set({ status: 'done', resultUrl: url, result, error: null }).where(eq(actions.id, row.id)).returning();
        return done!;
      } catch (err) {
        // Never retried on its own: for mail especially, a second try after an unclear failure could send twice.
        const message = err instanceof SourceError ? err.message : 'It did not go through.';
        if (!(err instanceof SourceError)) app.log.warn({ err }, 'action failed');
        const [failed] = await db.update(actions).set({ status: 'failed', error: message }).where(eq(actions.id, row.id)).returning();
        return failed!;
      }
    },

    async standing(userId) {
      const rows = await db.select().from(allowances).where(eq(allowances.userId, userId));
      return new Map(rows.filter((a) => !isLapsed(a)).map((a) => [`${a.kind}|${a.scope}`, a.id]));
    },
  };

  app.post<{ Params: { id: string } }>('/actions/:id/confirm', async (req): Promise<Action> => {
    const user = await ctx.requireUser(req);
    const body = ConfirmBody.safeParse(req.body ?? undefined);
    if (!body.success) throw new HttpError(400, 'bad_request', 'That is not something I can read.');
    const always = body.data?.always === true;
    const row = await find(user.id, req.params.id);
    if (row.status !== 'proposed') throw new HttpError(409, 'already_decided', row.status === 'done' ? 'That is already done.' : 'That can no longer be confirmed. Ask me again.');
    if (Date.now() - row.createdAt.getTime() > STALE_MS) {
      await db.update(actions).set({ status: 'cancelled', error: 'This was proposed more than a day ago.', decidedAt: new Date() }).where(eq(actions.id, row.id));
      throw new HttpError(409, 'stale', 'That was proposed more than a day ago. Ask me again if you still want it.');
    }
    if (!ctx.writer) throw new HttpError(503, 'not_ready', 'Connections are still starting. Try again in a moment.');
    // Decided before anything runs, so a refusal here leaves the card as it was.
    if (always && (!row.scope || !row.scopeLabel)) throw new HttpError(400, 'always_asks', 'I always ask before this one.');
    if (always) {
      const mine = await db.select().from(allowances).where(eq(allowances.userId, user.id));
      const held = mine.some((a) => a.kind === row.kind && a.scope === row.scope);
      if (!held && mine.filter((a) => !isLapsed(a)).length >= ALLOWANCE_LIMITS.count) throw new HttpError(409, 'too_many', `You have ${ALLOWANCE_LIMITS.count} standing permissions, which is the most there can be. Remove one first.`);
    }
    const ended = await ctx.doer!.run(user, row);
    if (!ended) throw new HttpError(409, 'already_decided', 'That is already being done.');
    // The permission is given only once the thing itself went through.
    if (always && ended.status === 'done') {
      const [made] = await db
        .insert(allowances)
        .values({ userId: user.id, kind: row.kind, scope: row.scope!, label: row.scopeLabel! })
        // Given again after it lapsed: it counts from now.
        .onConflictDoUpdate({ target: [allowances.userId, allowances.kind, allowances.scope], set: { label: row.scopeLabel!, lastUsedAt: new Date() } })
        .returning();
      const [linked] = await db.update(actions).set({ allowanceId: made!.id }).where(eq(actions.id, row.id)).returning();
      return toAction(linked!);
    }
    return toAction(ended);
  });

  app.post<{ Params: { id: string } }>('/actions/:id/cancel', async (req): Promise<Action> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    if (row.status !== 'proposed') return toAction(row);
    const [cancelled] = await db.update(actions).set({ status: 'cancelled', decidedAt: new Date() }).where(and(eq(actions.id, row.id), eq(actions.status, 'proposed'))).returning();
    return toAction(cancelled ?? row);
  });

  // ----- standing permissions: what she may do without asking -----

  app.get('/allowances', async (req): Promise<Allowance[]> => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(allowances).where(eq(allowances.userId, user.id)).orderBy(desc(allowances.createdAt));
    return rows.filter((a) => !isLapsed(a)).map(toAllowance);
  });

  /** Removing one puts the asking back at once. What was already done under it stays done. */
  app.delete<{ Params: { id: string } }>('/allowances/:id', async (req) => {
    const user = await ctx.requireUser(req);
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found', 'No such permission.');
    await db.delete(allowances).where(and(eq(allowances.id, req.params.id), eq(allowances.userId, user.id)));
    return { ok: true };
  });

  // Old proposals nobody answered are closed, so a forgotten card cannot be confirmed weeks later.
  // Standing permissions nobody used for a long time go the same way.
  const tidy = () => {
    void db
      .update(actions)
      .set({ status: 'cancelled', error: 'This was proposed more than a day ago.' })
      .where(and(eq(actions.status, 'proposed'), lt(actions.createdAt, new Date(Date.now() - STALE_MS))))
      .catch(() => {});
    void db
      .delete(allowances)
      .where(dsql`coalesce(${allowances.lastUsedAt}, ${allowances.createdAt}) < ${new Date(Date.now() - ALLOWANCE_LIMITS.idleDays * 86_400_000)}`)
      .catch(() => {});
  };
  const timer = setInterval(tidy, 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
