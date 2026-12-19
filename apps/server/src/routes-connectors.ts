import { ConnectorInput, ConnectorPatch, TrelloCopyInput, type TrelloCopyResult, type ConnectorInfo, type ConnectorsPage, type ItemInfo, type ScheduleItem, type TrelloBoardChoice } from '@ai-assist/core';
import { and, asc, desc, eq, gte, lt, notInArray, sql as dsql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { blindTerms, sealText } from './atrest.ts';
import { fromTrello } from './board.ts';
import { z } from 'zod';
import { calendarEvent, cardPatch, eventPatch, mailLabels, newListTarget, pickCard, pickEvent, pickList, pickMail, rawEmail, readNewListTarget, zonedInstant, type ActionKind, type CardChangePayload, type CardPayload, type EmailChangePayload, type EmailPayload, type EventChangePayload, type EventPayload } from './actions.ts';
import { createTrello, loadSecretsKey, scheduleWindow, SCHEDULE_LIMIT, whenOf, readVault, seal, SourceError, trelloFromEnv, unseal, vaultAvailable, type RawItem } from './connectors.ts';
import type { Db } from './db/index.ts';
import { connectors, items, users } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { finalSensitivity, redact } from './memory.ts';

type ConnectorRow = typeof connectors.$inferSelect;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const SYNC_EVERY_MS = 15 * 60_000;
// Her own board keeps its cards as items too, under a source of its own. It is not a connection: never listed, synced, changed or removed here.
type OutsideRow = ConnectorRow & { kind: Exclude<ConnectorRow['kind'], 'board'> };
const outside = (row: ConnectorRow): row is OutsideRow => row.kind !== 'board';
const NAMES = { obsidian: 'Obsidian vault', trello: 'Trello', gcal: 'Google Calendar', gmail: 'Gmail' } as const;
const STATE_MS = 10 * 60_000;

async function toInfo(db: Db, row: OutsideRow): Promise<ConnectorInfo> {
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
    canWrite: Boolean(row.config.write),
    canFile: Boolean(row.config.write && row.config.modify),
    learns: Boolean(row.config.learn),
  };
}

export async function connectorRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const key = await loadSecretsKey(env.secretsKey, env.filesDir);
  const syncing = new Set<string>();

  // Trello from the environment (TRELLO_API_KEY and TRELLO_TOKEN). When set, those are the key and token in use,
  // nothing about them is stored in the database, and the connection is made for the owner without the form.
  const envTrello = trelloFromEnv(env.trelloApiKey, env.trelloToken);
  if (envTrello.problem) app.log.warn(`Trello is not connected from the environment: ${envTrello.problem}`);
  async function ensureEnvTrello(userId: string) {
    if (!envTrello.creds) return;
    const existing = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, userId), eq(connectors.kind, 'trello'))).limit(1);
    if (existing.length === 0) await db.insert(connectors).values({ userId, kind: 'trello', name: NAMES.trello, secret: null, defaultSensitivity: 'normal' });
  }

  function trelloFor(row: ConnectorRow) {
    if (envTrello.creds) return (ctx.trelloFactory ?? createTrello)(envTrello.creds);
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
    if (!outside(row) || syncing.has(row.id)) return;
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
          const sensitivity = finalSensitivity(`${title}\n${text}`, 'You', row.defaultSensitivity);
          // A private item is stored encrypted, with a word index that does not hold the words.
          const hidden = sensitivity === 'private';
          return {
            userId: row.userId,
            connectorId: row.id,
            externalId: r.externalId.slice(0, 500),
            kind: r.kind,
            title: hidden ? sealText(title) : title,
            text: hidden ? sealText(text) : text,
            terms: hidden ? blindTerms(`${title}\n${text}`) : null,
            url: r.url,
            place: r.place.slice(0, 300),
            sensitivity,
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
              terms: dsql`excluded.terms`,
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

  async function find(userId: string, id: string): Promise<OutsideRow> {
    if (!isUuid(id)) throw new HttpError(404, 'not_found', 'No such connection.');
    const [row] = await db.select().from(connectors).where(and(eq(connectors.id, id), eq(connectors.userId, userId))).limit(1);
    if (!row || !outside(row)) throw new HttpError(404, 'not_found', 'No such connection.');
    return row;
  }
  const fresh = async (id: string) => toInfo(db, (await db.select().from(connectors).where(eq(connectors.id, id)).limit(1))[0] as OutsideRow);

  app.get('/connectors', async (req): Promise<ConnectorsPage> => {
    const user = await ctx.requireUser(req);
    await ensureEnvTrello(user.id);
    const rows = await db.select().from(connectors).where(eq(connectors.userId, user.id)).orderBy(connectors.createdAt);
    return {
      trelloEnv: { used: Boolean(envTrello.creds), problem: envTrello.problem },
      vaultAvailable: await vaultAvailable(env.vaultDir),
      connectors: await Promise.all(rows.filter(outside).map((r) => toInfo(db, r))),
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
  const pending = new Map<string, { userId: string; write: boolean; kind: 'gcal' | 'gmail'; at: number }>();
  const home = new URL(env.googleRedirectUrl).origin;

  app.post('/connectors/google/start', async (req) => {
    const user = await ctx.requireUser(req);
    const { kind, write } = z.object({ kind: z.enum(['gcal', 'gmail']), write: z.boolean().optional() }).parse(req.body);
    if (!ctx.google) throw new HttpError(409, 'no_google', 'Google is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env and restart.');
    const existing = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, user.id), eq(connectors.kind, kind))).limit(1);
    // Connected already: only a request for write permission sends the owner back through Google.
    if (existing.length && !write) throw new HttpError(409, 'already_connected', `${NAMES[kind]} is already connected.`);
    for (const [s, p] of pending) if (Date.now() - p.at > STATE_MS) pending.delete(s);
    const state = randomBytes(24).toString('base64url');
    pending.set(state, { userId: user.id, kind, write: Boolean(write), at: Date.now() });
    return { url: ctx.google.authUrl(kind, state, env.googleRedirectUrl, Boolean(write)) };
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
      const [had] = await db.select().from(connectors).where(and(eq(connectors.userId, user.id), eq(connectors.kind, wait.kind))).limit(1);
      if (had) {
        // The same connection, now with the wider permission the owner just granted.
        await db.update(connectors).set({ secret: seal(key, JSON.stringify({ refreshToken })), config: { ...had.config, write: wait.write, modify: wait.write && wait.kind === 'gmail' }, lastError: null }).where(eq(connectors.id, had.id));
        return back(`connected=${wait.kind}`);
      }
      const [row] = await db
        .insert(connectors)
        // Mail starts private: it is the most personal source, and much of it is written by other people.
        .values({ userId: user.id, kind: wait.kind, name: NAMES[wait.kind], secret: seal(key, JSON.stringify({ refreshToken })), config: { write: wait.write, modify: wait.write && wait.kind === 'gmail' }, defaultSensitivity: wait.kind === 'gmail' ? 'private' : 'normal' })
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

  // Copies whole Trello boards into the owner's own board here. It only reads Trello: nothing there is changed.
  app.post<{ Params: { id: string } }>('/connectors/:id/copy-boards', async (req): Promise<TrelloCopyResult> => {
    const user = await ctx.requireUser(req);
    const row = await find(user.id, req.params.id);
    if (row.kind !== 'trello') throw new HttpError(400, 'invalid_input', 'Only Trello has boards.');
    if (!ctx.board) throw new HttpError(503, 'not_ready', 'The board is not ready yet. Try again in a moment.');
    const input = TrelloCopyInput.parse(req.body);
    const out: TrelloCopyResult = { copied: [], skipped: [] };
    try {
      const trello = trelloFor(row);
      const all = await trello.boards();
      for (const id of [...new Set(input.boardIds)]) {
        const board = all.find((b) => b.id === id);
        if (!board) {
          out.skipped.push({ name: id, why: 'Trello has no such board on this account' });
          continue;
        }
        const copy = fromTrello(await trello.whole(board.id));
        const made = await ctx.board.copyIn(user.id, board.name, copy);
        if (typeof made === 'string') out.skipped.push({ name: board.name, why: made });
        else out.copied.push({ name: board.name, ...made, left: copy.left });
      }
    } catch (err) {
      // What was copied before Trello failed is kept, and said.
      if (out.copied.length) out.skipped.push({ name: 'The rest', why: err instanceof SourceError ? err.message : 'Trello could not be read' });
      else throw new HttpError(502, 'source_failed', err instanceof SourceError ? err.message : 'Could not read the boards.');
    }
    return out;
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
    if (patch.write !== undefined) {
      if (row.kind === 'obsidian') throw new HttpError(400, 'invalid_input', 'She only reads the vault.');
      // Google's permission is granted on Google's own screen, so it can be withdrawn here but not given.
      if (patch.write && row.kind !== 'trello') throw new HttpError(400, 'invalid_input', 'Turn this on with the button that takes you to Google.');
      set.config = { ...(set.config ?? row.config), write: patch.write, ...(patch.write ? {} : { modify: false }) };
    }
    if (patch.learn !== undefined) set.config = { ...(set.config ?? row.config), learn: patch.learn };
    if (Object.keys(set).length) await db.update(connectors).set(set).where(eq(connectors.id, row.id));
    // The other settings change what is stored, so read the source again; a change of permission alone does not.
    if (patch.defaultSensitivity || patch.boardIds) await sync((await find(user.id, row.id))!);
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
    if (row.kind === 'trello' && envTrello.creds) throw new HttpError(409, 'from_environment', 'Trello is connected from the server’s settings. Remove TRELLO_API_KEY and TRELLO_TOKEN from .env and restart, then disconnect it here.');
    await db.delete(connectors).where(eq(connectors.id, row.id));
    return { ok: true };
  });

  // What she has from the connected sources, newest first, optionally narrowed by a word.
  app.get<{ Querystring: { q?: string } }>('/items', async (req): Promise<ItemInfo[]> => {
    const user = await ctx.requireUser(req);
    const q = (req.query.q ?? '').trim().slice(0, 100);
    // Normal items are searched as text. Private ones are stored encrypted, so they are found through their word
    // index: whole words only, and every word typed has to be in the item.
    const hashes = q ? blindTerms(q) : [];
    const plain = dsql`(${items.sensitivity} = 'normal' and (${items.title} || ' ' || ${items.text}) ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'})`;
    const blind = hashes.length ? dsql`(${items.sensitivity} = 'private' and ${items.terms} @> ARRAY[${dsql.join(hashes.map((h) => dsql`${h}`), dsql`, `)}]::text[])` : dsql`false`;
    const where = q ? and(eq(items.userId, user.id), dsql`(${plain} or ${blind})`) : eq(items.userId, user.id);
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

  // The Schedule: everything with a date in a stretch of time, soonest first. Read only, and only for the owner's own eyes.
  app.get<{ Querystring: { from?: string; to?: string } }>('/schedule', async (req): Promise<ScheduleItem[]> => {
    const user = await ctx.requireUser(req);
    const { from, to } = scheduleWindow(req.query, new Date());
    const rows = await db
      .select({ i: items, source: connectors.name })
      .from(items)
      .innerJoin(connectors, eq(connectors.id, items.connectorId))
      .where(and(eq(items.userId, user.id), gte(items.dueAt, from), lt(items.dueAt, to)))
      .orderBy(asc(items.dueAt))
      .limit(SCHEDULE_LIMIT);
    return rows.map(({ i, source }) => {
      const { day, endAt, rest } = whenOf({ kind: i.kind, text: i.text, dueAt: i.dueAt! });
      return {
        id: i.id,
        kind: i.kind,
        source,
        title: i.title,
        place: i.place,
        excerpt: rest.replace(/\s+/g, ' ').trim().slice(0, 200),
        url: i.url,
        sensitivity: i.sensitivity,
        dueAt: i.dueAt!.toISOString(),
        endAt: endAt?.toISOString() ?? null,
        done: i.done,
        updatedAt: i.sourceUpdatedAt.toISOString(),
        allDay: day !== null,
        day,
      };
    });
  });

  // ----- writing: the one place anything outside this server is changed, and only from the confirm route -----
  const mine = (userId: string) => db.select().from(connectors).where(eq(connectors.userId, userId));
  const need = (rows: ConnectorRow[], kind: ConnectorRow['kind'], what: string) => {
    const row = rows.find((r) => r.kind === kind);
    if (!row?.config.write) throw new SourceError(`${what} is not allowed yet. Turn it on under Me → Connections.`);
    return row;
  };
  ctx.writer = {
    async allowed(userId) {
      const rows = await mine(userId);
      const kinds: ActionKind[] = [];
      const more: string[] = [];
      let boards: string[] = [];
      for (const r of rows) {
        if (!r.config.write) continue;
        if (r.kind === 'gcal' && ctx.google) kinds.push('create_event', 'update_event');
        if (r.kind === 'gmail' && ctx.google) {
          kinds.push('draft_email', 'send_email');
          if (r.config.modify) kinds.push('update_email');
          else more.push('You cannot mark, star, archive or trash their mail yet. If they ask, say it needs one more permission: Me → Connections → Gmail → “Let her file mail”.');
        }
        if (r.kind === 'trello' && (r.config.boards ?? []).length) {
          kinds.push('create_card', 'update_card');
          boards = (r.config.boards ?? []).map((b) => b.name);
        }
      }
      return { kinds, boards, more };
    },

    async place(userId, kind, payload) {
      const rows = await mine(userId);
      if (kind === 'create_event') {
        need(rows, 'gcal', 'Adding events');
        return { target: 'Your Google Calendar', targetId: null };
      }
      if (kind === 'update_event') {
        const row = need(rows, 'gcal', 'Changing events');
        const change = payload as EventChangePayload;
        const [owner] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
        // Found among the events already read from their calendar, by title. The title is compared here, not in SQL.
        const known = await db.select({ externalId: items.externalId, title: items.title, startsAt: items.dueAt }).from(items).where(and(eq(items.userId, userId), eq(items.connectorId, row.id), eq(items.kind, 'event'))).limit(2000);
        const which = pickEvent(known, change, owner?.timezone ?? 'UTC');
        if (!which.ok) throw new SourceError(which.problem);
        return { target: which.label, targetId: which.externalId };
      }
      if (kind === 'update_card') {
        const row = need(rows, 'trello', 'Changing cards');
        const change = payload as CardChangePayload;
        const known = await db.select({ externalId: items.externalId, title: items.title, place: items.place }).from(items).where(and(eq(items.userId, userId), eq(items.connectorId, row.id), eq(items.kind, 'card'))).limit(5000);
        const which = pickCard(known, change);
        if (!which.ok) throw new SourceError(which.problem);
        if (!change.list) return { target: which.label, targetId: `card:${which.externalId}` };
        // A move stays on the card's own board. The list is looked up now, so the card shows a real list.
        const board = (row.config.boards ?? []).filter((b) => which.place === b.name || which.place.startsWith(`${b.name} › `)).sort((a, b) => b.name.length - a.name.length)[0];
        if (!board) throw new SourceError('That card’s board is no longer one I read.');
        const [now] = await trelloFor(row).lists([board]);
        const list = now?.lists.find((l) => l.name.trim().toLowerCase() === change.list!.trim().toLowerCase());
        if (!list) throw new SourceError(`The ${board.name} board has no list called ${change.list}. Its lists are: ${(now?.lists ?? []).map((l) => l.name).join(', ') || 'none'}.`);
        return { target: `${which.label} → ${list.name}`, targetId: `card:${which.externalId}:${list.id}` };
      }
      if (kind === 'update_email') {
        const row = need(rows, 'gmail', 'Filing mail');
        if (!row.config.modify) throw new SourceError('Filing mail needs one more permission. Turn on “Let her file mail” under Me → Connections → Gmail.');
        const change = payload as EmailChangePayload;
        const known = await db.select({ externalId: items.externalId, title: items.title, place: items.place, text: items.text, url: items.url, at: items.sourceUpdatedAt }).from(items).where(and(eq(items.userId, userId), eq(items.connectorId, row.id), eq(items.kind, 'email'))).limit(5000);
        const which = pickMail(known, change);
        if (!which.ok) throw new SourceError(which.problem);
        return { target: which.label, targetId: which.target };
      }
      if (kind === 'create_card') {
        const row = need(rows, 'trello', 'Adding cards');
        const card = payload as CardPayload;
        const where = pickList(await trelloFor(row).lists(row.config.boards ?? []), { board: card.board, list: card.list });
        if (!where.ok) throw new SourceError(where.problem);
        // A board with no lists: the card shows that a list will be made, and it is made only on confirmation.
        if (!where.listId) return { target: `${where.boardName} › ${where.listName} (a new list; the board has none yet)`, targetId: newListTarget(where.boardId, where.listName) };
        return { target: `${where.boardName} › ${where.listName}`, targetId: where.listId };
      }
      need(rows, 'gmail', kind === 'send_email' ? 'Sending mail' : 'Drafting mail');
      return { target: kind === 'send_email' ? 'Sent from your Gmail address' : 'Your Gmail drafts', targetId: null };
    },

    async run(userId, kind, payload, targetId, timezone) {
      const rows = await mine(userId);
      if (kind === 'create_card') {
        const row = need(rows, 'trello', 'Adding cards');
        const card = payload as CardPayload;
        if (!targetId) throw new SourceError('The list for this card is no longer known. Ask me again.');
        // A date alone is due at the end of that day; Trello wants an instant.
        const due = card.due ? (card.due.length === 10 ? `${card.due}T23:59:00` : `${card.due}:00`) : null;
        const fresh = readNewListTarget(targetId);
        if (fresh) {
          // Still only on a board she reads. If a list of that name appeared since the proposal, use it rather than make a twin.
          const board = (row.config.boards ?? []).find((b) => b.id === fresh.boardId);
          if (!board) throw new SourceError('That board is no longer one I read. Ask me again.');
          const [now] = await trelloFor(row).lists([board]);
          const there = now?.lists.find((l) => l.name.trim().toLowerCase() === fresh.listName.trim().toLowerCase());
          targetId = there?.id ?? (await trelloFor(row).createList(board.id, fresh.listName)).id;
        }
        return trelloFor(row).createCard({ listId: targetId, title: card.title, notes: card.notes, due: due ? zonedInstant(due, timezone) : null });
      }
      if (kind === 'update_card') {
        const row = need(rows, 'trello', 'Changing cards');
        const m = /^card:([A-Za-z0-9]{1,64})(?::([A-Za-z0-9]{1,64}))?$/.exec(targetId ?? '');
        if (!m) throw new SourceError('Which card this was for is no longer known. Ask me again.');
        const change = payload as CardChangePayload;
        const done = await trelloFor(row).updateCard(m[1]!, cardPatch(change, m[2] ?? null, timezone), change.comment);
        // An archived card is off the board now. Forgotten here at once, so the next of a run of changes does not see it still there.
        if (change.archive) await db.delete(items).where(and(eq(items.connectorId, row.id), eq(items.externalId, m[1]!)));
        void sync(row).catch(() => {});
        return done;
      }
      if (!ctx.google) throw new SourceError('Google is not set up on this server.');
      if (kind === 'update_email') {
        const row = need(rows, 'gmail', 'Filing mail');
        if (!row.config.modify) throw new SourceError('Filing mail needs one more permission. Turn on “Let her file mail” under Me → Connections → Gmail.');
        const change = mailLabels(payload as EmailChangePayload);
        const done = await ctx.google.fileMail(googleToken(row), targetId ?? '', change);
        void sync(row).catch(() => {});
        return done;
      }
      if (kind === 'update_event') {
        const row = need(rows, 'gcal', 'Changing events');
        // Stored as "calendar:event". A calendar's id can hold a colon; an event's cannot.
        const cut = targetId ? targetId.lastIndexOf(':') : -1;
        if (!targetId || cut < 1) throw new SourceError('Which event this was for is no longer known. Ask me again.');
        const calendarId = targetId.slice(0, cut);
        const eventId = targetId.slice(cut + 1);
        const token = googleToken(row);
        const change = payload as EventChangePayload;
        const done = await ctx.google.patchEvent(token, calendarId, eventId, eventPatch(change, await ctx.google.getEvent(token, calendarId, eventId), timezone));
        // Read the calendar again now, so what she knows about the event matches what it says.
        void sync(row).catch(() => {});
        return done;
      }
      if (kind === 'create_event') return ctx.google.createEvent(googleToken(need(rows, 'gcal', 'Adding events')), calendarEvent(payload as EventPayload, timezone));
      const token = googleToken(need(rows, 'gmail', kind === 'send_email' ? 'Sending mail' : 'Drafting mail'));
      return kind === 'send_email' ? ctx.google.sendMail(token, rawEmail(payload as EmailPayload)) : ctx.google.createDraft(token, rawEmail(payload as EmailPayload));
    },
  };

  // Keep everything fresh in the background. One pass at a time; errors are recorded on the connection.
  // An owner who already exists gets the environment's Trello connection at startup, without opening Me first.
  try {
    for (const u of await db.select({ id: users.id }).from(users)) await ensureEnvTrello(u.id);
  } catch (err) {
    app.log.warn({ err }, 'could not set up Trello from the environment');
  }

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
