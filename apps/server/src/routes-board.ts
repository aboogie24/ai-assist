import { BOARD_LIMITS, BoardCardInput, BoardCardPatch, BoardInput, BoardListInput, BoardListPatch, BoardPatch, type Board, type BoardCard, type BoardsPage, type CheckItem } from '@ai-assist/core';
import { and, asc, desc, eq, inArray, isNull, sql as raw } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { blindTerms, sealText } from './atrest.ts';
import { ADD_CARD, AddCard, addCardTool, BOARD_SOURCE, boardBlock, cardLine, cardPlace, cardRef, CARDS_IN_LISTING, CARDS_IN_REPLY, cardText, LIST_CARDS, ListCards, listCardsTool, orderCards, pickNamed, readChecklist, reorder, STARTER_BOARD, STARTER_LISTS, tickSteps, UPDATE_CARD, UpdateCard, updateCardTool, type CardLine } from './board.ts';
import { boardCards, boardLists, boards, connectors, items } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { finalSensitivity, redact } from './memory.ts';
import { inputProblem, timesFor } from './tasks.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type BoardRow = typeof boards.$inferSelect;
type ListRow = typeof boardLists.$inferSelect;
type CardRow = typeof boardCards.$inferSelect;
type CardSet = Partial<typeof boardCards.$inferInsert>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toCard = (c: CardRow): BoardCard => ({
  id: c.id,
  listId: c.listId,
  title: c.title,
  notes: c.notes,
  checklist: readChecklist(c.checklist),
  sensitivity: c.sensitivity,
  dueAt: iso(c.dueAt),
  allDay: c.allDay,
  source: c.source,
  archivedAt: iso(c.archivedAt),
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});
const steps = (list: CheckItem[]) => JSON.stringify(list.slice(0, BOARD_LIMITS.checklist));
/** The same filter as typed text: credentials out. */
const clean = (s: string) => redact(s).trim();

/** The owner's own board: theirs by hand through these routes, and hers to keep in a conversation. */
export function boardRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  /** Everything the owner has on their boards, in order. */
  async function load(userId: string) {
    const bs = await db.select().from(boards).where(eq(boards.userId, userId)).orderBy(asc(boards.position), asc(boards.createdAt));
    const ls = await db.select().from(boardLists).where(eq(boardLists.userId, userId)).orderBy(asc(boardLists.position), asc(boardLists.createdAt));
    const cs = await db.select().from(boardCards).where(eq(boardCards.userId, userId)).orderBy(asc(boardCards.position), asc(boardCards.createdAt));
    return { bs, ls, cs };
  }

  async function page(userId: string): Promise<BoardsPage> {
    const { bs, ls, cs } = await load(userId);
    const out: Board[] = bs.map((b) => {
      const mine = ls.filter((l) => l.boardId === b.id);
      const ids = new Set(mine.map((l) => l.id));
      return {
        id: b.id,
        name: b.name,
        lists: mine.map((l) => ({ id: l.id, name: l.name, done: l.done, cards: cs.filter((c) => c.listId === l.id && !c.archivedAt).map(toCard) })),
        archived: cs
          .filter((c) => c.archivedAt && ids.has(c.listId))
          .sort((x, y) => y.archivedAt!.getTime() - x.archivedAt!.getTime())
          .slice(0, 200)
          .map(toCard),
      };
    });
    return { boards: out, limits: { ...BOARD_LIMITS } };
  }

  // ----- the copy in `items`: how she finds a card by word, mentions it when due and links it in the Atlas -----

  /** The owner's "source" for their own cards. Made the first time it is needed; never synced, never listed under Connections. */
  async function sourceId(userId: string): Promise<string> {
    const [have] = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, userId), eq(connectors.kind, 'board'))).limit(1);
    if (have) return have.id;
    const [made] = await db.insert(connectors).values({ userId, kind: 'board', name: BOARD_SOURCE, secret: null, defaultSensitivity: 'normal' }).returning({ id: connectors.id });
    return made!.id;
  }

  /** Brings the copies of these cards in line with the cards: written again, or removed when the card is gone or put away. */
  async function mirror(userId: string, cardIds: string[]): Promise<void> {
    if (cardIds.length === 0) return;
    const source = await sourceId(userId);
    const rows = await db
      .select({ c: boardCards, list: boardLists.name, finished: boardLists.done, board: boards.name })
      .from(boardCards)
      .innerJoin(boardLists, eq(boardLists.id, boardCards.listId))
      .innerJoin(boards, eq(boards.id, boardLists.boardId))
      .where(and(eq(boardCards.userId, userId), inArray(boardCards.id, cardIds)));
    const live = rows.filter((r) => !r.c.archivedAt);
    const gone = cardIds.filter((id) => !live.some((r) => r.c.id === id));
    if (gone.length) await db.delete(items).where(and(eq(items.connectorId, source), inArray(items.externalId, gone)));
    const now = new Date();
    for (let i = 0; i < live.length; i += 200) {
      const batch = live.slice(i, i + 200).map(({ c, list, finished, board }) => {
        const text = cardText(c.notes, readChecklist(c.checklist));
        // A private card is stored encrypted here too, with a word index that does not hold the words.
        const hidden = c.sensitivity === 'private';
        return {
          userId,
          connectorId: source,
          externalId: c.id,
          kind: 'card' as const,
          title: hidden ? sealText(c.title) : c.title,
          text: hidden ? sealText(text) : text,
          terms: hidden ? blindTerms(`${c.title}\n${text}`) : null,
          url: null,
          place: cardPlace(board, list).slice(0, 300),
          sensitivity: c.sensitivity,
          dueAt: c.dueAt,
          done: finished,
          sourceUpdatedAt: c.updatedAt,
          syncedAt: now,
        };
      });
      await db
        .insert(items)
        .values(batch)
        .onConflictDoUpdate({
          target: [items.connectorId, items.externalId],
          set: { title: raw`excluded.title`, text: raw`excluded.text`, terms: raw`excluded.terms`, place: raw`excluded.place`, sensitivity: raw`excluded.sensitivity`, dueAt: raw`excluded.due_at`, done: raw`excluded.done`, sourceUpdatedAt: raw`excluded.source_updated_at`, syncedAt: raw`excluded.synced_at` },
        });
    }
  }
  const cardIdsOn = async (listIds: string[]) => (listIds.length ? (await db.select({ id: boardCards.id }).from(boardCards).where(inArray(boardCards.listId, listIds))).map((c) => c.id) : []);

  // ----- the changes themselves, shared by the routes and her tools -----

  async function makeBoard(userId: string, name: string, lists?: string[]): Promise<{ board: BoardRow; lists: ListRow[] }> {
    const count = Number((await db.select({ n: raw<number>`count(*)` }).from(boards).where(eq(boards.userId, userId)))[0]?.n ?? 0);
    if (count >= BOARD_LIMITS.boards) throw new HttpError(400, 'too_many', `You already have ${BOARD_LIMITS.boards} boards, the most I keep.`);
    const [board] = await db.insert(boards).values({ userId, name, position: count }).returning();
    const names = lists ?? [...STARTER_LISTS];
    const made = await db
      .insert(boardLists)
      // With the usual lists the last one holds what is finished; with the owner's own, one called "Done" does.
      .values(names.map((n, i) => ({ userId, boardId: board!.id, name: n, position: i, done: lists ? n.trim().toLowerCase() === 'done' : i === names.length - 1 })))
      .returning();
    return { board: board!, lists: made.sort((a, b) => a.position - b.position) };
  }

  const openOnBoard = async (boardId: string) =>
    Number(
      (
        await db
          .select({ n: raw<number>`count(*)` })
          .from(boardCards)
          .innerJoin(boardLists, eq(boardLists.id, boardCards.listId))
          .where(and(eq(boardLists.boardId, boardId), isNull(boardCards.archivedAt)))
      )[0]?.n ?? 0,
    );

  /** Puts a card on a list at a place (the bottom when none is given) and numbers that list again. */
  async function seat(cardId: string, listId: string, to?: number): Promise<void> {
    const there = await db.select({ id: boardCards.id }).from(boardCards).where(and(eq(boardCards.listId, listId), isNull(boardCards.archivedAt))).orderBy(asc(boardCards.position), asc(boardCards.createdAt));
    const order = reorder(there.map((c) => c.id), cardId, to);
    await db.update(boardCards).set({ listId }).where(eq(boardCards.id, cardId));
    for (const [i, id] of order.entries()) await db.update(boardCards).set({ position: i }).where(eq(boardCards.id, id));
  }

  async function addCard(userId: string, list: ListRow, input: { title: string; notes?: string; checklist?: CheckItem[]; dueAt: Date | null; allDay: boolean; private?: boolean; source: 'hand' | 'chat'; messageId?: string | null }): Promise<CardRow> {
    if ((await openOnBoard(list.boardId)) >= BOARD_LIMITS.cards) throw new HttpError(400, 'too_many', `That board already has ${BOARD_LIMITS.cards} cards, the most I keep on one. Put some away first.`);
    const title = clean(input.title).slice(0, BOARD_LIMITS.title) || '(untitled)';
    const notes = clean(input.notes ?? '').slice(0, BOARD_LIMITS.notes);
    const checklist = (input.checklist ?? []).map((s) => ({ text: clean(s.text).slice(0, BOARD_LIMITS.checkItem), done: s.done })).filter((s) => s.text);
    const [made] = await db
      .insert(boardCards)
      .values({
        userId,
        listId: list.id,
        title,
        notes,
        checklist: steps(checklist),
        sensitivity: finalSensitivity(`${title}\n${cardText(notes, checklist)}`, 'You', input.private ? 'private' : 'normal'),
        dueAt: input.dueAt,
        allDay: Boolean(input.dueAt && input.allDay),
        position: 1_000_000,
        source: input.source,
        sourceMessageId: input.messageId ?? null,
      })
      .returning();
    await seat(made!.id, list.id);
    await mirror(userId, [made!.id]);
    return made!;
  }

  /** Applies a change to a card: its words, its date, where it is, and whether it is put away. */
  async function changeCard(userId: string, row: CardRow, change: { title?: string; notes?: string; checklist?: CheckItem[]; dueAt?: Date | null; allDay?: boolean; private?: boolean; list?: ListRow; position?: number; archived?: boolean }): Promise<CardRow> {
    const set: CardSet = { updatedAt: new Date() };
    if (change.title !== undefined) set.title = clean(change.title).slice(0, BOARD_LIMITS.title) || row.title;
    if (change.notes !== undefined) set.notes = clean(change.notes).slice(0, BOARD_LIMITS.notes);
    if (change.checklist !== undefined) set.checklist = steps(change.checklist.map((s) => ({ text: clean(s.text).slice(0, BOARD_LIMITS.checkItem), done: s.done })).filter((s) => s.text));
    // The owner may mark a card private or normal by hand; wording alone never takes a private mark off.
    if (change.private !== undefined) set.sensitivity = change.private ? 'private' : 'normal';
    else if ((set.title !== undefined || set.notes !== undefined || set.checklist !== undefined) && row.sensitivity === 'normal')
      set.sensitivity = finalSensitivity(`${set.title ?? row.title}\n${cardText(set.notes ?? row.notes, readChecklist(set.checklist ?? row.checklist))}`, 'You', 'normal');
    if (change.dueAt !== undefined) {
      set.dueAt = change.dueAt;
      if (!change.dueAt) set.allDay = false;
    }
    if (change.allDay !== undefined) set.allDay = change.allDay && Boolean(change.dueAt === undefined ? row.dueAt : change.dueAt);
    if (change.archived === true) set.archivedAt = row.archivedAt ?? new Date();
    if (change.archived === false) set.archivedAt = null;
    const target = change.list ?? null;
    const wasAway = row.archivedAt !== null;
    const away = change.archived ?? wasAway;
    if (!away) {
      // A card arriving on a board, from another one or from being put away, counts against that board's limit.
      const to = target ?? (await db.select().from(boardLists).where(eq(boardLists.id, row.listId)).limit(1))[0]!;
      const arriving = wasAway || !(await sameBoard(row.listId, to));
      if (arriving && (await openOnBoard(to.boardId)) >= BOARD_LIMITS.cards) throw new HttpError(400, 'too_many', `That board already has ${BOARD_LIMITS.cards} cards, the most I keep on one.`);
    }
    await db.update(boardCards).set(set).where(eq(boardCards.id, row.id));
    if (away) {
      if (target) await db.update(boardCards).set({ listId: target.id }).where(eq(boardCards.id, row.id));
    } else if (target || change.position !== undefined || wasAway) await seat(row.id, target?.id ?? row.listId, change.position);
    await mirror(userId, [row.id]);
    return (await db.select().from(boardCards).where(eq(boardCards.id, row.id)).limit(1))[0]!;
  }
  const sameBoard = async (listId: string, to: ListRow) => (await db.select({ b: boardLists.boardId }).from(boardLists).where(eq(boardLists.id, listId)).limit(1))[0]?.b === to.boardId;

  const need = <T>(row: T | undefined, what: string): T => {
    if (!row) throw new HttpError(404, 'not_found', `No such ${what}.`);
    return row;
  };
  const boardOf = async (userId: string, id: string) => need(UUID.test(id) ? (await db.select().from(boards).where(and(eq(boards.userId, userId), eq(boards.id, id))).limit(1))[0] : undefined, 'board');
  const listOf = async (userId: string, id: string) => need(UUID.test(id) ? (await db.select().from(boardLists).where(and(eq(boardLists.userId, userId), eq(boardLists.id, id))).limit(1))[0] : undefined, 'list');
  const cardOf = async (userId: string, id: string) => need(UUID.test(id) ? (await db.select().from(boardCards).where(and(eq(boardCards.userId, userId), eq(boardCards.id, id))).limit(1))[0] : undefined, 'card');

  /** Moves one row of an ordered set to a new place and numbers the set again. */
  async function shift(all: { id: string }[], id: string, to: number, write: (id: string, position: number) => Promise<unknown>) {
    for (const [i, one] of reorder(all.map((a) => a.id), id, to).entries()) await write(one, i);
  }

  // ----- the owner's routes -----

  app.get('/boards', async (req): Promise<BoardsPage> => page((await ctx.requireUser(req)).id));

  app.post('/boards', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const input = BoardInput.parse(req.body);
    await makeBoard(user.id, input.name, input.lists);
    return page(user.id);
  });

  app.patch<{ Params: { id: string } }>('/boards/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await boardOf(user.id, req.params.id);
    const patch = BoardPatch.parse(req.body);
    if (patch.name !== undefined && patch.name !== row.name) {
      await db.update(boards).set({ name: patch.name }).where(eq(boards.id, row.id));
      // Every card says where it is, so its copy is written again under the new name.
      const lists = await db.select({ id: boardLists.id }).from(boardLists).where(eq(boardLists.boardId, row.id));
      await mirror(user.id, await cardIdsOn(lists.map((l) => l.id)));
    }
    if (patch.position !== undefined) {
      const all = await db.select({ id: boards.id }).from(boards).where(eq(boards.userId, user.id)).orderBy(asc(boards.position), asc(boards.createdAt));
      await shift(all, row.id, patch.position, (id, position) => db.update(boards).set({ position }).where(eq(boards.id, id)));
    }
    return page(user.id);
  });

  app.delete<{ Params: { id: string } }>('/boards/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await boardOf(user.id, req.params.id);
    const lists = await db.select({ id: boardLists.id }).from(boardLists).where(eq(boardLists.boardId, row.id));
    const cards = await cardIdsOn(lists.map((l) => l.id));
    await db.delete(boards).where(eq(boards.id, row.id));
    await mirror(user.id, cards);
    return page(user.id);
  });

  app.post<{ Params: { id: string } }>('/boards/:id/lists', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await boardOf(user.id, req.params.id);
    const input = BoardListInput.parse(req.body);
    const have = await db.select({ id: boardLists.id }).from(boardLists).where(eq(boardLists.boardId, row.id));
    if (have.length >= BOARD_LIMITS.lists) throw new HttpError(400, 'too_many', `A board holds at most ${BOARD_LIMITS.lists} lists.`);
    await db.insert(boardLists).values({ userId: user.id, boardId: row.id, name: input.name, position: have.length, done: input.done ?? false });
    return page(user.id);
  });

  app.patch<{ Params: { id: string } }>('/board-lists/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await listOf(user.id, req.params.id);
    const patch = BoardListPatch.parse(req.body);
    if (patch.name !== undefined || patch.done !== undefined) {
      await db.update(boardLists).set({ ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.done !== undefined ? { done: patch.done } : {}) }).where(eq(boardLists.id, row.id));
      await mirror(user.id, await cardIdsOn([row.id]));
    }
    if (patch.position !== undefined) {
      const all = await db.select({ id: boardLists.id }).from(boardLists).where(eq(boardLists.boardId, row.boardId)).orderBy(asc(boardLists.position), asc(boardLists.createdAt));
      await shift(all, row.id, patch.position, (id, position) => db.update(boardLists).set({ position }).where(eq(boardLists.id, id)));
    }
    return page(user.id);
  });

  // Removing a list removes its cards with it, the ones put away too. The apps ask first.
  app.delete<{ Params: { id: string } }>('/board-lists/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await listOf(user.id, req.params.id);
    const cards = await cardIdsOn([row.id]);
    await db.delete(boardLists).where(eq(boardLists.id, row.id));
    await mirror(user.id, cards);
    return page(user.id);
  });

  app.post('/board-cards', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const input = BoardCardInput.parse(req.body);
    const list = await listOf(user.id, input.listId);
    await addCard(user.id, list, { title: input.title, notes: input.notes, checklist: input.checklist, dueAt: input.dueAt ? new Date(input.dueAt) : null, allDay: Boolean(input.allDay), private: input.private, source: 'hand' });
    return page(user.id);
  });

  app.patch<{ Params: { id: string } }>('/board-cards/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await cardOf(user.id, req.params.id);
    const patch = BoardCardPatch.parse(req.body);
    await changeCard(user.id, row, {
      title: patch.title,
      notes: patch.notes,
      checklist: patch.checklist,
      dueAt: patch.dueAt === undefined ? undefined : patch.dueAt ? new Date(patch.dueAt) : null,
      allDay: patch.allDay,
      private: patch.private,
      list: patch.listId ? await listOf(user.id, patch.listId) : undefined,
      position: patch.position,
      archived: patch.archived,
    });
    return page(user.id);
  });

  app.delete<{ Params: { id: string } }>('/board-cards/:id', async (req): Promise<BoardsPage> => {
    const user = await ctx.requireUser(req);
    const row = await cardOf(user.id, req.params.id);
    await db.delete(boardCards).where(eq(boardCards.id, row.id));
    await mirror(user.id, [row.id]);
    return page(user.id);
  });

  // ----- hers, in a conversation -----

  ctx.board = {
    async copyIn(userId, name, copy) {
      const title = name.trim().slice(0, BOARD_LIMITS.name) || 'Board';
      const have = await db.select({ name: boards.name }).from(boards).where(eq(boards.userId, userId));
      if (have.length >= BOARD_LIMITS.boards) return `you already have ${BOARD_LIMITS.boards} boards, the most I keep`;
      // A second copy would double every card, so a board already here under that name is left alone.
      if (have.some((b) => b.name.trim().toLowerCase() === title.toLowerCase())) return 'you already have a board with that name here; rename or delete it to copy again';
      if (copy.lists.length === 0) return 'it has no lists';
      const [board] = await db.insert(boards).values({ userId, name: title, position: have.length }).returning();
      const lists = await db.insert(boardLists).values(copy.lists.map((l, i) => ({ userId, boardId: board!.id, name: l.name, position: i, done: l.done }))).returning();
      const idAt = new Map(lists.map((l) => [l.position, l.id]));
      const rows = copy.lists.flatMap((l, i) =>
        l.cards.map((card, at) => {
          const title_ = clean(card.title) || '(untitled)';
          const notes = clean(card.notes);
          const checklist = card.checklist.map((x) => ({ text: clean(x.text), done: x.done })).filter((x) => x.text);
          return { userId, listId: idAt.get(i)!, title: title_, notes, checklist: steps(checklist), sensitivity: finalSensitivity(`${title_}\n${cardText(notes, checklist)}`, 'You', 'normal'), dueAt: card.dueAt, allDay: false, position: at, source: 'hand' as const };
        }),
      );
      const made: string[] = [];
      for (let i = 0; i < rows.length; i += 200) made.push(...(await db.insert(boardCards).values(rows.slice(i, i + 200)).returning({ id: boardCards.id })).map((r) => r.id));
      for (let i = 0; i < made.length; i += 200) await mirror(userId, made.slice(i, i + 200));
      return { lists: lists.length, cards: made.length };
    },

    async forReply(userId, opts) {
      const now = new Date();
      const zone = opts.zone;
      const changed: string[] = [];
      // A private card goes to the model only when the owner allowed private things for this message, or when it
      // was added from a message that is already in front of the model.
      const visible = (c: CardRow) => c.sensitivity === 'normal' || opts.privateOk || (c.sourceMessageId !== null && opts.inHistory.has(c.sourceMessageId));

      const read = async () => {
        const { bs, ls, cs } = await load(userId);
        const listById = new Map(ls.map((l) => [l.id, l]));
        const boardById = new Map(bs.map((b) => [b.id, b]));
        const line = (c: CardRow): CardLine => {
          const list = listById.get(c.listId)!;
          return { id: c.id, title: c.title, board: boardById.get(list.boardId)!.name, list: list.name, finished: list.done, dueAt: c.dueAt, allDay: c.allDay, checklist: readChecklist(c.checklist), archived: c.archivedAt !== null };
        };
        return { bs, ls, cs, listById, line };
      };
      const first = await read();
      const waiting = first.cs.filter((c) => !c.archivedAt && !first.listById.get(c.listId)!.done);
      const shown = orderCards(waiting.filter(visible));
      const trello = (await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.userId, userId), eq(connectors.kind, 'trello'))).limit(1)).length > 0;

      /** The board meant, or the only one. */
      const boardFor = (bs: BoardRow[], said?: string): BoardRow | string => {
        if (said) return pickNamed(bs, said, 'board');
        if (bs.length === 1) return bs[0]!;
        return bs.length ? `They have more than one board: ${bs.map((b) => `"${b.name}"`).join(', ')}. Say which in "board", or ask them.` : 'There is no board yet.';
      };

      const find = (cs: CardRow[], code: string): CardRow | string => {
        const ref = code.replace(/[[\]\s]/g, '').toLowerCase();
        const hits = cs.filter((c) => visible(c) && (c.id === ref || (ref.length >= 6 && c.id.startsWith(ref))));
        if (hits.length === 1) return hits[0]!;
        return hits.length ? 'That code fits more than one card. Use the whole code.' : `There is no card with the code "${code}". Use a code from the board you were given, or call ${LIST_CARDS}.`;
      };

      return {
        tools: opts.canChange ? [addCardTool, updateCardTool, listCardsTool] : [],
        prompt: boardBlock({
          boards: first.bs.map((b) => ({ name: b.name, lists: first.ls.filter((l) => l.boardId === b.id).map((l) => ({ name: l.name, done: l.done, count: first.cs.filter((c) => c.listId === l.id && !c.archivedAt).length })) })),
          cards: shown.slice(0, CARDS_IN_REPLY).map(first.line),
          more: Math.max(0, shown.length - CARDS_IN_REPLY),
          withheldPrivate: waiting.length - shown.length,
          canChange: opts.canChange,
          trello,
          now,
          zone,
        }),
        async onTool(call) {
          if (call.name !== ADD_CARD && call.name !== UPDATE_CARD && call.name !== LIST_CARDS) return null;
          if (!opts.canChange) return { text: 'Not done: the board cannot be used from this kind of reply.', isError: true };
          try {
            const { bs, ls, cs, listById, line } = await read();
            if (call.name === LIST_CARDS) {
              const got = ListCards.safeParse(call.input ?? {});
              if (!got.success) return { text: `Not read: ${inputProblem(got.error)}.`, isError: true };
              let lists = ls;
              if (got.data.board) {
                const b = pickNamed(bs, got.data.board, 'board');
                if (typeof b === 'string') return { text: `Not read: ${b}`, isError: true };
                lists = lists.filter((l) => l.boardId === b.id);
              }
              if (got.data.list) {
                const named = lists.filter((l) => l.name.trim().toLowerCase() === got.data.list!.toLowerCase());
                const l = named.length ? named : [pickNamed(lists, got.data.list, 'list')];
                if (typeof l[0] === 'string') return { text: `Not read: ${l[0]}`, isError: true };
                lists = l as ListRow[];
              }
              const ids = new Set(lists.map((l) => l.id));
              const on = cs.filter((c) => ids.has(c.listId) && (got.data.archived ? c.archivedAt !== null : c.archivedAt === null) && (got.data.list || got.data.archived || !listById.get(c.listId)!.done));
              const mine = on.filter(visible);
              const held = on.length - mine.length;
              opts.onStep?.(LIST_CARDS);
              if (mine.length === 0) return { text: `No cards there.${held ? ` ${held} private one${held === 1 ? ' is' : 's are'} not shown to you.` : ''}` };
              return { text: `${mine.slice(0, CARDS_IN_LISTING).map((c) => cardLine(line(c), now, zone)).join('\n')}${mine.length > CARDS_IN_LISTING ? `\n…and ${mine.length - CARDS_IN_LISTING} more. Ask for one list at a time.` : ''}${held ? `\n${held} private card${held === 1 ? ' is' : 's are'} not shown to you.` : ''}` };
            }

            if (call.name === ADD_CARD) {
              const got = AddCard.safeParse(call.input);
              if (!got.success) return { text: `Not added: ${inputProblem(got.error)}.`, isError: true };
              const a = got.data;
              let board: BoardRow;
              let lists: ListRow[];
              if (bs.length === 0) {
                // The first card makes the first board, so "put that on my board" works on day one.
                const made = await makeBoard(userId, a.board ?? STARTER_BOARD);
                board = made.board;
                lists = made.lists;
              } else {
                const b = boardFor(bs, a.board);
                if (typeof b === 'string') return { text: `Not added: ${b}`, isError: true };
                board = b;
                lists = ls.filter((l) => l.boardId === b.id);
              }
              if (lists.length === 0) return { text: `Not added: "${board.name}" has no lists yet. Tell them to add one under Board.`, isError: true };
              const list = a.list ? pickNamed(lists, a.list, 'list') : lists[0]!;
              if (typeof list === 'string') return { text: `Not added: ${list}`, isError: true };
              const same = cs.find((c) => !c.archivedAt && visible(c) && listById.get(c.listId)?.boardId === board.id && c.title.trim().toLowerCase() === a.title.toLowerCase());
              if (same) return { text: `Not added: that card is already on the board as [${cardRef(same.id)}], on "${listById.get(same.listId)!.name}". To change it, use ${UPDATE_CARD}.`, isError: true };
              const times = timesFor({ due: a.due }, zone);
              const made = await addCard(userId, list, { title: a.title, notes: a.notes, checklist: a.checklist?.map((text) => ({ text, done: false })), dueAt: times.dueAt, allDay: times.allDay, private: a.private, source: 'chat', messageId: opts.messageId });
              changed.push(ADD_CARD);
              opts.onStep?.(ADD_CARD);
              return { text: `Added: [${cardRef(made.id)}] ${made.title} (${cardPlace(board.name, list.name)}${a.due ? `; due ${a.due.replace('T', ' ')}` : ''}). Tell them what you added and where.` };
            }

            const got = UpdateCard.safeParse(call.input);
            if (!got.success) return { text: `Not changed: ${inputProblem(got.error)}.`, isError: true };
            const u = got.data;
            const found = find(cs, u.card);
            if (typeof found === 'string') return { text: `Not changed: ${found}`, isError: true };
            const home = listById.get(found.listId)!;
            if (found.archivedAt && !u.restore) return { text: 'Not changed: that card was put away. Bring it back with "restore" first.', isError: true };
            if (u.restore && !found.archivedAt) return { text: 'Not changed: that card is on the board already.', isError: true };
            let target: ListRow | undefined;
            if (u.done) {
              target = ls.find((l) => l.boardId === home.boardId && l.done);
              if (!target) return { text: 'Not changed: that board has no list marked as finished. Ask them which list it should go to.', isError: true };
              if (target.id === found.listId) return { text: 'Not changed: that card is already on the finished list.', isError: true };
            } else if (u.list) {
              const b = u.board ? pickNamed(bs, u.board, 'board') : bs.find((x) => x.id === home.boardId)!;
              if (typeof b === 'string') return { text: `Not changed: ${b}`, isError: true };
              const l = pickNamed(ls.filter((x) => x.boardId === b.id), u.list, 'list');
              if (typeof l === 'string') return { text: `Not changed: ${l}`, isError: true };
              target = l;
            } else if (u.board) return { text: 'Not changed: say which list on that board it should go to.', isError: true };
            let checklist: CheckItem[] | undefined;
            const missing: string[] = [];
            if (u.add_steps || u.check || u.uncheck) {
              checklist = readChecklist(found.checklist);
              if (u.add_steps) checklist = [...checklist, ...u.add_steps.map((text) => ({ text, done: false }))].slice(0, BOARD_LIMITS.checklist);
              for (const [said, done] of [[u.check, true], [u.uncheck, false]] as const) {
                if (!said) continue;
                const ticked = tickSteps(checklist, said, done);
                checklist = ticked.checklist;
                missing.push(...ticked.missing);
              }
            }
            const times = u.due === undefined ? undefined : u.due === 'none' ? { dueAt: null, allDay: false } : timesFor({ due: u.due }, zone);
            const after = await changeCard(userId, found, { title: u.title, notes: u.notes, checklist, dueAt: times?.dueAt, allDay: times?.allDay, list: target, archived: u.archive ? true : u.restore ? false : undefined });
            changed.push(UPDATE_CARD);
            opts.onStep?.(UPDATE_CARD);
            const fresh = await read();
            const what = u.archive ? 'Put away' : u.restore ? 'Brought back' : u.done ? 'Marked done' : target && target.id !== found.listId ? 'Moved' : 'Changed';
            const lost = missing.length ? ` No step matched ${missing.map((m) => `"${m}"`).join(', ')}; its steps are: ${readChecklist(after.checklist).map((s) => `"${s.text}"`).join(', ') || 'none'}.` : '';
            return { text: `${what}: ${cardLine(fresh.line(after), now, zone).slice(2)}.${lost} Tell them what changed.` };
          } catch (err) {
            if (err instanceof HttpError) return { text: `Not done: ${err.message}`, isError: true };
            return { text: 'Not done: the board could not be changed just now. Tell them it was not saved.', isError: true };
          }
        },
        used: () => changed,
      };
    },
  };
}
