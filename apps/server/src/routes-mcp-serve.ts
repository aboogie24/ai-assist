import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createLimiter, hashToken } from './auth.ts';
import { readChecklist } from './board.ts';
import { accessTokens, boardCards, boardLists, boards, routines, tasks, users } from './db/schema.ts';
import type { Ctx, UserRow } from './http.ts';
import { bearerAccessToken, createServed, type Reader } from './mcp-serve.ts';
import { activeFacts } from './store.ts';

/**
 * POST /serve/mcp: the tools in mcp-serve.ts, for another assistant holding one of the owner's access tokens.
 * Each request stands alone (no session is kept), is answered as plain JSON, and reads only.
 */
export function mcpServeRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  // Wrong tokens from one address. A token is 256 random bits, so this is against noise rather than guessing.
  const wrong = createLimiter(20, 15 * 60_000);

  const refuse = (reply: FastifyReply, status: number, message: string) =>
    reply
      .status(status)
      .header('www-authenticate', 'Bearer')
      .send({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });

  function readerFor(user: UserRow): Reader {
    return {
      zone: user.timezone,
      tasks: () => db.select().from(tasks).where(and(eq(tasks.userId, user.id), eq(tasks.state, 'open'))),
      async board() {
        const bs = await db.select().from(boards).where(eq(boards.userId, user.id)).orderBy(asc(boards.position), asc(boards.createdAt));
        const ls = await db.select().from(boardLists).where(eq(boardLists.userId, user.id)).orderBy(asc(boardLists.position), asc(boardLists.createdAt));
        const cs = await db.select().from(boardCards).where(and(eq(boardCards.userId, user.id), isNull(boardCards.archivedAt))).orderBy(asc(boardCards.position), asc(boardCards.createdAt));
        const boardOf = new Map(bs.map((b) => [b.id, b]));
        const listOf = new Map(ls.map((l) => [l.id, l]));
        return {
          boards: bs.map((b) => ({ name: b.name, lists: ls.filter((l) => l.boardId === b.id).map((l) => ({ name: l.name, done: l.done })) })),
          cards: cs.flatMap((c) => {
            const list = listOf.get(c.listId);
            const board = list && boardOf.get(list.boardId);
            if (!list || !board) return [];
            return [{ id: c.id, title: c.title, notes: c.notes, board: board.name, list: list.name, finished: list.done, dueAt: c.dueAt, allDay: c.allDay, checklist: readChecklist(c.checklist), sensitivity: c.sensitivity }];
          }),
        };
      },
      memories: () => activeFacts(db, user.id),
      routines: () => db.select().from(routines).where(and(eq(routines.userId, user.id), eq(routines.status, 'saved'))).orderBy(asc(routines.at)),
    };
  }

  app.post('/serve/mcp', async (req, reply) => {
    const token = bearerAccessToken(req.headers.authorization);
    const [row] = token
      ? await db
          .select({ id: accessTokens.id, name: accessTokens.name, user: users })
          .from(accessTokens)
          .innerJoin(users, eq(users.id, accessTokens.userId))
          .where(and(eq(accessTokens.tokenHash, hashToken(token)), isNull(accessTokens.revokedAt)))
          .limit(1)
      : [];
    if (!row) {
      if (!wrong.allow(req.ip)) return refuse(reply, 429, 'Too many requests with a wrong access token. Wait a few minutes.');
      return refuse(reply, 401, 'This needs an access token: send it as "Authorization: Bearer nfro_…". The owner makes one with the access-token command.');
    }
    await db.update(accessTokens).set({ lastUsedAt: new Date() }).where(eq(accessTokens.id, row.id));

    const server = createServed(readerFor(row.user), { ownerName: row.user.name, onCall: (tool) => app.log.info(`MCP: ${row.name} read ${tool}.`) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      app.log.error(err);
      if (!reply.raw.headersSent) reply.raw.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Something went wrong on the server.' }, id: null }));
    }
  });

  // Nothing is streamed and no session is kept, so there is nothing to listen to or to end.
  const notHere = async (_req: unknown, reply: FastifyReply) => reply.status(405).header('allow', 'POST').send({ jsonrpc: '2.0', error: { code: -32000, message: 'Only POST is used here.' }, id: null });
  app.get('/serve/mcp', notHere);
  app.delete('/serve/mcp', notHere);
}
