import { ConnectorInput, ConnectorPatch, type ConnectorInfo, type ConnectorsPage, type ItemInfo, type TrelloBoardChoice } from '@ai-assist/core';
import { and, desc, eq, notInArray, sql as dsql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createTrello, loadSecretsKey, readVault, seal, SourceError, unseal, vaultAvailable, type RawItem } from './connectors.ts';
import type { Db } from './db/index.ts';
import { connectors, items } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { finalSensitivity, redact } from './memory.ts';

type ConnectorRow = typeof connectors.$inferSelect;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const SYNC_EVERY_MS = 15 * 60_000;
const NAMES = { obsidian: 'Obsidian vault', trello: 'Trello', gcal: 'Google Calendar', gmail: 'Gmail' } as const;
const STATE_MS = 10 * 60_000;

async function toInfo(db: Db, row: ConnectorRow): Promise<ConnectorInfo> {
  const [count] = await db
    .select({ total: dsql<number>`count(*)`, priv: dsql<number>`count(*) filter (where ${items.sensitivity} = 'private')` })
    .from(items)
    .where(eq(items.connectorId, row.id));
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    defaultSensitivity: row.defaultSensitivity,
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    lastError: row.lastError,
    itemCount: Number(count?.total ?? 0),
    privateCount: Number(count?.priv ?? 0),
    boards: row.config.boards ?? [],
  };
}

export async function connectorRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const key = await loadSecretsKey(env.secretsKey, env.filesDir);
  const syncing = new Set<string>();

  function trelloFor(row: ConnectorRow) {
    if (!row.secret) throw new SourceError('The Trello key and token are missing. Remove this connection and add it again.');
    let parsed: { key: string; token: string };
    try {
      parsed = JSON.parse(unseal(key, row.secret));
    } catch {
      throw new SourceError('The saved Trello token cannot be read (the server’s secrets key changed). Remove this connection and add it again.');
    }
    return (ctx.trelloFactory ?? createTrello)(parsed);
  }

  function googleToken(row: ConnectorRow): string {
    try {
      return (JSON.parse(unseal(key, row.secret ?? '')) as { refreshToken: string }).refreshToken;
    } catch {
      throw new SourceError('The saved Google access cannot be read (the server’s secrets key changed). Disconnect and connect again.');
    }
  }

  /** Pulls everything from the source, runs the filter layer, and replaces what is stored. */
  async function sync(row: ConnectorRow): Promise<void> {
    if (syncing.has(row.id)) return;
    syncing.add(row.id);
    try {
      let raw: RawItem[];
      // Ids that are still in the source. Null means "exactly the ones just read".
      let listed: string[] | null = null;
      if (row.kind === 'gcal' || row.kind === 'gmail') {
        if (!ctx.google) throw new SourceError('Google is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env and restart.');
        const refreshToken = googleToken(row);
        if (row.kind === 'gcal') raw = await ctx.google.events(refreshToken);
        else {
          // Mail does not change once received, so only messages not stored yet are fetched.
          const have = await db.select({ id: items.externalId }).from(items).where(eq(items.connectorId, row.id));
          const got = await ctx.google.mail(refreshToken, new Set(have.map((h) => h.id)));
          raw = got.items;
          listed = got.listed;
        }
      } else if (row.kind === 'obsidian') {
        if (!(await vaultAvailable(env.vaultDir))) throw new SourceError('No vault is mounted. Set OBSIDIAN_VAULT in .env to your vault folder and restart.');
        raw = await readVault(env.vaultDir);
      } else {
        const boards = row.config.boards ?? [];
        raw = boards.length ? await trelloFor(row).cards(boards) : [];
      }

      const now = new Date();
      for (let i = 0; i < raw.length; i += 200) {
        const batch = raw.slice(i, i + 200).map((r) => {
          // The same filter as typed text: credentials out, sensitive topics tagged private.
          const text = redact(r.text);
          const title = redact(r.title).slice(0, 300) || '(untitled)';
          return {
            userId: row.userId,
            connectorId: row.id,
            externalId: r.externalId.slice(0, 500),
            kind: r.kind,
            title,
            text,
            url: r.url,
            place: r.place.slice(0, 300),
            sensitivity: finalSensitivity(`${title}\n${text}`, 'You', row.defaultSensitivity),
            dueAt: r.dueAt,
            done: r.done,
            sourceUpdatedAt: r.updatedAt,
            syncedAt: now,
          };
        });
        await db
          .insert(items)
          .values(batch)
          .onConflictDoUpdate({
            target: [items.connectorId, items.externalId],
            set: {
              title: dsql`excluded.title`,
              text: dsql`excluded.text`,
              url: dsql`excluded.url`,
              place: dsql`excluded.place`,
              sensitivity: dsql`excluded.sensitivity`,
              dueAt: dsql`excluded.due_at`,
              done: dsql`excluded.done`,
              sourceUpdatedAt: dsql`excluded.source_updated_at`,
              syncedAt: dsql`excluded.synced_at`,
            },
          });
      }
      // Anything no longer in the source is forgotten here too.
      const keep = listed ?? raw.map((r) => r.externalId.slice(0, 500));
      await db.delete(items).where(keep.length ? and(eq(items.connectorId, row.id), notInArray(items.externalId, keep)) : eq(items.connectorId, row.id));
      await db.update(connectors).set({ lastSyncAt: now, lastError: null }).where(eq(connectors.id, row.id));
    } catch (err) {
      const message = err instanceof SourceError ? err.message : 'The sync failed. See the server log.';
      if (!(err instanceof SourceError)) app.log.error({ err }, 'connector sync failed');
      await db.update(connectors).set({ lastError: message }).where(eq(connectors.id, row.id));
    } finally {
      syncing.delete(row.id);
    }
  }

  async function find(userId: string, id: string): Promise<ConnectorRow> {
    if (!isUuid(id)) throw new HttpError(404, 'not_found', 'No such connection.');
    const [row] = await db.select().from(connectors).where(and(eq(connectors.id, id), eq(connectors.userId, userId))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such connection.');
    return row;
  }
  const fresh = async (id: string) => toInfo(db, (await db.select().from(connectors).where(eq(connectors.id, id)).limit(1))[0]!);

  app.get('/connectors', async (req): Promise<ConnectorsPage> => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(connectors).where(eq(connectors.userId, user.id)).orderBy(connectors.createdAt);
    return {
      vaultAvailable: await vaultAvailable(env.vaultDir),
      connectors: await Promise.all(rows.map((r) => toInfo(db, r))),
      google: { configured: Boolean(ctx.google), redirectUri: env.googleRedirectUrl },
    };
  });

  app.post('/connectors', async (req): Promise<ConnectorInfo> => {
    const user = await ctx.requireUser(req);
    const input = ConnectorInput.parse(req.body);
    const existing = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, user.id), eq(connectors.kind, input.kind))).limit(1);
    if (existing.length) throw new HttpError(409, 'already_connected', `${NAMES[input.kind]} is already connected.`);

    let secret: string | null = null;
    if (input.kind === 'obsidian') {
      if (!(await vaultAvailable(env.vaultDir))) throw new HttpError(409, 'no_vault', 'No vault is mounted. Set OBSIDIAN_VAULT in .env to your vault folder and restart.');
    } else {
      // Check the key and token before saving them.
      try {
        await (ctx.trelloFactory ?? createTrello)({ key: input.key, token: input.token }).boards();
      } catch (err) {
        throw new HttpError(400, 'source_refused', err instanceof SourceError ? err.message : 'Could not check the key and token with Trello.');
      }
      secret = seal(key, JSON.stringify({ key: input.key, token: input.token }));
    }
    const [row] = await db
      .insert(connectors)
      // Notes default to private: a vault tends to hold the most personal writing. Cards default to normal.
      .values({ userId: user.id, kind: input.kind, name: NAMES[input.kind], secret, defaultSensitivity: input.kind === 'obsidian' ? 'private' : 'normal' })
      .returning();
    if (row!.kind === 'obsidian') await sync(row!);
    return fresh(row!.id);
  });

  // ----- Google: sign-in happens in the owner's browser, then Google sends them back here with a code -----
  const pending = new Map<string, { userId: string; kind: 'gcal' | 'gmail'; at: number }>();
  const home = new URL(env.googleRedirectUrl).origin;

  app.post('/connectors/google/start', async (req) => {
    const user = await ctx.requireUser(req);
    const { kind } = z.object({ kind: z.enum(['gcal', 'gmail']) }).parse(req.body);
    if (!ctx.google) throw new HttpError(409, 'no_google', 'Google is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env and restart.');
    const existing = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, user.id), eq(connectors.kind, kind))).limit(1);
    if (existing.length) throw new HttpError(409, 'already_connected', `${NAMES[kind]} is already connected.`);
    for (const [s, p] of pending) if (Date.now() - p.at > STATE_MS) pending.delete(s);
    const state = randomBytes(24).toString('base64url');
    pending.set(state, { userId: user.id, kind, at: Date.now() });
    return { url: ctx.google.authUrl(kind, state, env.googleRedirectUrl) };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/connectors/google/callback', async (req, reply) => {
    const back = (query: string) => reply.redirect(`${home}/?${query}`);
    // The state value proves this return trip belongs to a sign-in this owner started here, minutes ago.
    const wait = req.query.state ? pending.get(req.query.state) : undefined;
    if (req.query.state) pending.delete(req.query.state);
    let user;
    try {
      user = await ctx.requireUser(req);
    } catch {
      return back('connect_error=signed_out');
    }
    if (!wait || wait.userId !== user.id || Date.now() - wait.at > STATE_MS) return back('connect_error=expired');
    if (req.query.error || !req.query.code) return back(`connect_error=${req.query.error === 'access_denied' ? 'declined' : 'failed'}`);
    if (!ctx.google) return back('connect_error=failed');
    try {
      const { refreshToken } = await ctx.google.exchange(req.query.code, env.googleRedirectUrl);
      const [row] = await db
        .insert(connectors)
        // Mail starts private: it is the most personal source, and much of it is written by other people.
        .values({ userId: user.id, kind: wait.kind, name: NAMES[wait.kind], secret: seal(key, JSON.stringify({ refreshToken })), defaultSensitivity: wait.kind === 'gmail' ? 'private' : 'normal' })
        .returning();
      await sync(row!);
      return back(`connected=${wait.kind}`);
    } catch (err) {
      req.log.warn({ err: err instanceof SourceError ? err.message : err }, 'google connect failed');
      return back('connect_error=failed');
    }
  });

  // The boards on the Trello account, with the ones she reads ticked.
  app.get<{ Params: { id: string } }>('/connectors/:id/boards', async (req): Promise<TrelloBoardChoice[]> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    if (row.kind !== 'trello') throw new HttpError(400, 'invalid_input', 'Only Trello has boards.');
    const chosen = new Set((row.config.boards ?? []).map((b) => b.id));
    try {
      return (await trelloFor(row).boards()).map((b) => ({ id: b.id, name: b.name, selected: chosen.has(b.id) }));
    } catch (err) {
      throw new HttpError(502, 'source_failed', err instanceof SourceError ? err.message : 'Could not list the boards.');
    }
  });

  app.patch<{ Params: { id: string } }>('/connectors/:id', async (req): Promise<ConnectorInfo> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    const patch = ConnectorPatch.parse(req.body);
    const set: Partial<typeof connectors.$inferInsert> = {};
    if (patch.defaultSensitivity) set.defaultSensitivity = patch.defaultSensitivity;
    if (patch.boardIds) {
      if (row.kind !== 'trello') throw new HttpError(400, 'invalid_input', 'Only Trello has boards.');
      let all;
      try {
        all = await trelloFor(row).boards();
      } catch (err) {
        throw new HttpError(502, 'source_failed', err instanceof SourceError ? err.message : 'Could not list the boards.');
      }
      const wanted = new Set(patch.boardIds);
      set.config = { ...row.config, boards: all.filter((b) => wanted.has(b.id)).map((b) => ({ id: b.id, name: b.name })) };
    }
    if (Object.keys(set).length) await db.update(connectors).set(set).where(eq(connectors.id, row.id));
    // Both settings change what is stored, so read the source again now.
    await sync((await find(user.id, row.id))!);
    return fresh(row.id);
  });

  app.post<{ Params: { id: string } }>('/connectors/:id/sync', async (req): Promise<ConnectorInfo> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    await sync(row);
    return fresh(row.id);
  });

  // Removing a connection also removes everything it brought in.
  app.delete<{ Params: { id: string } }>('/connectors/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    await db.delete(connectors).where(eq(connectors.id, row.id));
    return { ok: true };
  });

  // What she has from the connected sources, newest first, optionally narrowed by a word.
  app.get<{ Querystring: { q?: string } }>('/items', async (req): Promise<ItemInfo[]> => {
    const user = await ctx.requireUser(req);
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const where = q ? and(eq(items.userId, user.id), dsql`(${items.title} || ' ' || ${items.text}) ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'}`) : eq(items.userId, user.id);
    const rows = await db
      .select({ i: items, source: connectors.name })
      .from(items)
      .innerJoin(connectors, eq(connectors.id, items.connectorId))
      .where(where)
      .orderBy(desc(items.sourceUpdatedAt))
      .limit(40);
    return rows.map(({ i, source }) => ({
      id: i.id,
      kind: i.kind,
      source,
      title: i.title,
      place: i.place,
      excerpt: i.text.replace(/\s+/g, ' ').slice(0, 200),
      url: i.url,
      sensitivity: i.sensitivity,
      dueAt: i.dueAt?.toISOString() ?? null,
      done: i.done,
      updatedAt: i.sourceUpdatedAt.toISOString(),
    }));
  });

  // Keep everything fresh in the background. One pass at a time; errors are recorded on the connection.
  const timer = setInterval(async () => {
    try {
      for (const row of await db.select().from(connectors)) await sync(row);
    } catch (err) {
      app.log.warn({ err }, 'background sync failed');
    }
  }, SYNC_EVERY_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
