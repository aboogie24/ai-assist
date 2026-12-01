import type { Action } from '@ai-assist/core';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { PAYLOADS, SkillPayload } from './actions.ts';
import { SourceError } from './connectors.ts';
import { actions } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { toAction } from './store.ts';

/** A proposal is good for a day. After that the moment has passed, and she is asked again instead. */
const STALE_MS = 24 * 3_600_000;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** Confirming or cancelling something she proposed. Confirm is the only route that changes anything outside this server. */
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

  app.post<{ Params: { id: string } }>('/actions/:id/confirm', async (req): Promise<Action> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    if (row.status !== 'proposed') throw new HttpError(409, 'already_decided', row.status === 'done' ? 'That is already done.' : 'That can no longer be confirmed. Ask me again.');
    if (Date.now() - row.createdAt.getTime() > STALE_MS) {
      await db.update(actions).set({ status: 'cancelled', error: 'This was proposed more than a day ago.', decidedAt: new Date() }).where(eq(actions.id, row.id));
      throw new HttpError(409, 'stale', 'That was proposed more than a day ago. Ask me again if you still want it.');
    }
    if (!ctx.writer) throw new HttpError(503, 'not_ready', 'Connections are still starting. Try again in a moment.');
    // Claimed first, so a double click or a second device cannot run it twice.
    const claimed = await db.update(actions).set({ status: 'running', decidedAt: new Date() }).where(and(eq(actions.id, row.id), eq(actions.status, 'proposed'))).returning({ id: actions.id });
    if (claimed.length === 0) throw new HttpError(409, 'already_decided', 'That is already being done.');
    try {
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
      const [done] = await db.update(actions).set({ status: 'done', resultUrl: url, result, error: null }).where(eq(actions.id, row.id)).returning();
      return toAction(done!);
    } catch (err) {
      // Never retried on its own: for mail especially, a second try after an unclear failure could send twice.
      const message = err instanceof SourceError ? err.message : 'It did not go through.';
      if (!(err instanceof SourceError)) req.log.warn({ err }, 'action failed');
      const [failed] = await db.update(actions).set({ status: 'failed', error: message }).where(eq(actions.id, row.id)).returning();
      return toAction(failed!);
    }
  });

  app.post<{ Params: { id: string } }>('/actions/:id/cancel', async (req): Promise<Action> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    if (row.status !== 'proposed') return toAction(row);
    const [cancelled] = await db.update(actions).set({ status: 'cancelled', decidedAt: new Date() }).where(and(eq(actions.id, row.id), eq(actions.status, 'proposed'))).returning();
    return toAction(cancelled ?? row);
  });

  // Old proposals nobody answered are closed, so a forgotten card cannot be confirmed weeks later.
  const timer = setInterval(() => {
    void db
      .update(actions)
      .set({ status: 'cancelled', error: 'This was proposed more than a day ago.' })
      .where(and(eq(actions.status, 'proposed'), lt(actions.createdAt, new Date(Date.now() - STALE_MS))))
      .catch(() => {});
  }, 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
