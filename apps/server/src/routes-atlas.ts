import { EntityPatch, type Atlas, type AtlasNode, type EntityDetail } from '@ai-assist/core';
import { and, desc, eq, inArray, isNull, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildMatcher, coOccurrence, ENTITIES_SYSTEM, entitiesPrompt, entityKey, EntityList, guessKind, isAboutOwner, ME_ID, namesInMemories, ownerEdges, peopleFromSources, sameNameish, usableName, type EntityKind } from './atlas.ts';
import type { Db } from './db/index.ts';
import { connectors, entities, entityLinks, facts, items, users } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { inferencesFor, logCall, monthSpendUsd } from './store.ts';

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
/** How long links are trusted before the next look at the Atlas rebuilds them. */
const RELINK_AFTER_MS = 2 * 60_000;
const MAX_ENTITIES = 300;

/** The memories that are about the owner themselves (their subject is "You"). */
async function ownerFacts(db: Db, userId: string) {
  return db
    .select()
    .from(facts)
    .where(and(eq(facts.userId, userId), isNull(facts.deletedAt), dsql`lower(trim(${facts.subject})) = 'you'`))
    .orderBy(desc(facts.updatedAt));
}

/** The memories and items that mention an entity, for scoping a conversation to it. Null if it is not the owner's. */
export async function entityScope(db: Db, userId: string, entityId: string): Promise<{ name: string; kind: EntityKind; me?: boolean; factIds: Set<string>; itemIds: Set<string> } | null> {
  if (entityId === ME_ID) return { name: 'Me', kind: 'person', me: true, factIds: new Set((await ownerFacts(db, userId)).map((f) => f.id)), itemIds: new Set() };
  if (!isUuid(entityId)) return null;
  const [row] = await db.select().from(entities).where(and(eq(entities.id, entityId), eq(entities.userId, userId))).limit(1);
  if (!row) return null;
  const links = await db.select().from(entityLinks).where(eq(entityLinks.entityId, row.id));
  return {
    name: row.name,
    kind: row.kind,
    factIds: new Set(links.filter((l) => l.targetKind === 'fact').map((l) => l.targetId)),
    itemIds: new Set(links.filter((l) => l.targetKind === 'item').map((l) => l.targetId)),
  };
}

/** Puts a person, project or topic on the map unless it is already there. True if it was added. */
export async function addEntity(db: Db, userId: string, name: string, kind: EntityKind, source: 'memory' | 'source' | 'model', aliases: string[] = []): Promise<boolean> {
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!usableName(clean)) return false;
  // Already on the map under this name or as another entity's alias (a renamed or hidden one included).
  const existing = await db.select({ key: entities.key, aliases: entities.aliases }).from(entities).where(eq(entities.userId, userId));
  const taken = new Set(existing.flatMap((e) => [e.key, ...e.aliases.map(entityKey)]));
  if (taken.has(entityKey(clean))) return false;
  const added = await db
    .insert(entities)
    .values({ userId, key: entityKey(clean), name: clean, kind, source, aliases: aliases.map((a) => a.trim()).filter((a) => usableName(a) && entityKey(a) !== entityKey(clean)).slice(0, 5) })
    .onConflictDoNothing()
    .returning({ id: entities.id });
  return added.length > 0;
}

export function atlasRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const linkedAt = new Map<string, number>();
  const add = (userId: string, name: string, kind: EntityKind, source: 'memory' | 'source' | 'model', aliases: string[] = []) => addEntity(db, userId, name, kind, source, aliases);

  /** Entities that need no model: who and what memories are about, and the Trello boards being read. */
  async function seed(userId: string) {
    const subjects = await db.selectDistinct({ subject: facts.subject }).from(facts).where(and(eq(facts.userId, userId), isNull(facts.deletedAt)));
    for (const { subject } of subjects) if (!isAboutOwner(subject)) await add(userId, subject, guessKind(subject), 'memory');
    await seedNames(userId);
    const sources = await db.select({ config: connectors.config }).from(connectors).where(and(eq(connectors.userId, userId), eq(connectors.kind, 'trello')));
    for (const s of sources) for (const board of s.config.boards ?? []) await add(userId, board.name, 'project', 'source');
    await seedPeople(userId);
  }

  /**
   * People and places named inside memories, whoever the memory is filed under. Read on this server, so a
   * private memory ("my children are ...") puts its people on the map without being shown to any model.
   */
  async function seedNames(userId: string) {
    const rows = await db.select({ text: facts.text }).from(facts).where(and(eq(facts.userId, userId), isNull(facts.deletedAt))).orderBy(desc(facts.updatedAt)).limit(2000);
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
    const known = await db.select({ name: entities.name, aliases: entities.aliases }).from(entities).where(eq(entities.userId, userId));
    const taken = known.flatMap((e) => [e.name, ...e.aliases]);
    let room = MAX_ENTITIES - known.length;
    for (const found of namesInMemories(rows.map((r) => r.text))) {
      if (room <= 0) break;
      if ((owner?.name && sameNameish(found.name, owner.name)) || taken.some((t) => sameNameish(found.name, t))) continue;
      await add(userId, found.name, found.kind, 'memory', found.aliases);
      taken.push(found.name, ...found.aliases);
      room -= 1;
    }
  }

  /**
   * People the owner exchanges mail or shares events with, seen more than once. Read from the stored items
   * on this server with no model call, so private mail adds names to the map without leaving the machine.
   */
  async function seedPeople(userId: string) {
    const rows = await db
      // The whole text is read and cut here, not in the query: a private item's text is stored encrypted.
      .select({ kind: items.kind, text: items.text })
      .from(items)
      .where(and(eq(items.userId, userId), inArray(items.kind, ['email', 'event'])))
      .orderBy(desc(items.sourceUpdatedAt))
      .limit(3000);
    if (rows.length === 0) return;
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
    const known = await db.select({ name: entities.name, aliases: entities.aliases }).from(entities).where(eq(entities.userId, userId));
    const taken = known.flatMap((e) => [e.name, ...e.aliases]);
    let room = MAX_ENTITIES - known.length;
    for (const name of peopleFromSources(rows.map((r) => ({ kind: r.kind, text: r.text.slice(0, 1500) })), { ownerName: owner?.name })) {
      if (room <= 0) break;
      // Someone already on the map under part of this name (a "Dana" from memory, a renamed or hidden entry) is left as they are.
      if ((owner?.name && sameNameish(name, owner.name)) || taken.some((t) => sameNameish(name, t))) continue;
      await add(userId, name, 'person', 'source');
      taken.push(name);
      room -= 1;
    }
  }

  /** Finds every mention of every entity in memories and connected items. All on this server. */
  async function relink(userId: string) {
    await seed(userId);
    const all = await db.select().from(entities).where(and(eq(entities.userId, userId), eq(entities.hidden, false)));
    const match = buildMatcher(all);
    const links: { entityId: string; targetKind: 'fact' | 'item'; targetId: string }[] = [];
    for (const f of await db.select({ id: facts.id, subject: facts.subject, text: facts.text }).from(facts).where(and(eq(facts.userId, userId), isNull(facts.deletedAt)))) {
      for (const entityId of match(`${f.subject}\n${f.text}`)) links.push({ entityId, targetKind: 'fact', targetId: f.id });
    }
    for (const i of await db.select({ id: items.id, title: items.title, text: items.text, place: items.place }).from(items).where(eq(items.userId, userId))) {
      for (const entityId of match(`${i.title}\n${i.place}\n${i.text}`)) links.push({ entityId, targetKind: 'item', targetId: i.id });
    }
    await db.transaction(async (tx) => {
      const ids = (await tx.select({ id: entities.id }).from(entities).where(eq(entities.userId, userId))).map((e) => e.id);
      if (ids.length) await tx.delete(entityLinks).where(inArray(entityLinks.entityId, ids));
      for (let i = 0; i < links.length; i += 1000) await tx.insert(entityLinks).values(links.slice(i, i + 1000)).onConflictDoNothing();
    });
    linkedAt.set(userId, Date.now());
  }

  async function nodes(userId: string): Promise<AtlasNode[]> {
    const rows = await db
      .select({
        e: entities,
        factCount: dsql<number>`count(*) filter (where ${entityLinks.targetKind} = 'fact')`,
        itemCount: dsql<number>`count(*) filter (where ${entityLinks.targetKind} = 'item')`,
      })
      .from(entities)
      .leftJoin(entityLinks, eq(entityLinks.entityId, entities.id))
      .where(and(eq(entities.userId, userId), eq(entities.hidden, false)))
      .groupBy(entities.id);
    return rows
      .map((r) => ({ id: r.e.id, name: r.e.name, kind: r.e.kind, factCount: Number(r.factCount), itemCount: Number(r.itemCount), ...(r.e.alwaysAllow ? { alwaysAllow: true } : {}) }))
      // Something nothing mentions has no place on the map.
      .filter((n) => n.factCount + n.itemCount > 0)
      .sort((a, b) => b.factCount * 3 + b.itemCount - (a.factCount * 3 + a.itemCount))
      .slice(0, 150);
  }

  async function atlas(userId: string): Promise<Atlas> {
    if (Date.now() - (linkedAt.get(userId) ?? 0) > RELINK_AFTER_MS) await relink(userId);
    const shown = await nodes(userId);
    const ids = new Set(shown.map((n) => n.id));
    const links = shown.length ? await db.select({ entityId: entityLinks.entityId, targetId: entityLinks.targetId, targetKind: entityLinks.targetKind }).from(entityLinks).where(inArray(entityLinks.entityId, [...ids])) : [];
    const edges = coOccurrence(links);
    // The owner sits in the middle, joined to everything on the map: by memory, or failing that by their sources.
    const mine = await ownerFacts(db, userId);
    const mineTo = ownerEdges(links);
    if (mine.length === 0 && mineTo.length === 0) return { nodes: shown, edges: edges.slice(0, 400) };
    const me: AtlasNode = { id: ME_ID, name: 'Me', kind: 'person', factCount: mine.length, itemCount: 0, me: true };
    return { nodes: [me, ...shown], edges: [...mineTo, ...edges].slice(0, 400) };
  }

  app.get('/atlas', async (req): Promise<Atlas> => atlas((await ctx.requireUser(req)).id));

  // The one step that uses a model: it reads normal memories and the titles of normal items, never private ones.
  app.post('/atlas/rebuild', async (req): Promise<Atlas> => {
    const user = await ctx.requireUser(req);
    const provider = ctx.provider;
    if (provider && !(env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd)) {
      const normalFacts = await db
        .select({ id: facts.id, subject: facts.subject, text: facts.text })
        .from(facts)
        .where(and(eq(facts.userId, user.id), isNull(facts.deletedAt), eq(facts.sensitivity, 'normal')))
        .orderBy(desc(facts.updatedAt))
        .limit(300);
      const titles = await db
        .select({ kind: items.kind, place: items.place, title: items.title })
        .from(items)
        .where(and(eq(items.userId, user.id), eq(items.sensitivity, 'normal')))
        .orderBy(desc(items.sourceUpdatedAt))
        .limit(250);
      if (normalFacts.length + titles.length > 0) {
        try {
          const model = env.models.general;
          const result = await provider.json({ purpose: 'entities', model: model.model, effort: model.effort, system: ENTITIES_SYSTEM, prompt: entitiesPrompt({ facts: normalFacts, titles }), schema: EntityList });
          await logCall(db, { userId: user.id, purpose: 'entities', provider: provider.name, model: result.model, taskClass: 'general', usage: result.usage, factIds: normalFacts.map((f) => f.id), itemsSent: titles.length });
          const [{ have } = { have: 0 }] = await db.select({ have: dsql<number>`count(*)` }).from(entities).where(eq(entities.userId, user.id));
          for (const e of (result.value?.entities ?? []).slice(0, Math.max(0, MAX_ENTITIES - Number(have)))) await add(user.id, e.name, e.kind, 'model', e.aliases);
        } catch (err) {
          req.log.warn({ err }, 'entity extraction failed; the map is rebuilt from what is already known');
        }
      }
    }
    await relink(user.id);
    return atlas(user.id);
  });

  async function find(userId: string, id: string) {
    if (!isUuid(id)) throw new HttpError(404, 'not_found', 'No such place on the map.');
    const [row] = await db.select().from(entities).where(and(eq(entities.id, id), eq(entities.userId, userId))).limit(1);
    if (!row) throw new HttpError(404, 'not_found', 'No such place on the map.');
    return row;
  }

  /** What has been worked out about one person, found by any of the names they go by. "me" is the owner. */
  const workedOutAbout = async (userId: string, ownerName: string, names: string[]) => {
    const keys = new Set(names.map((n) => (n === ME_ID ? 'me' : n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())));
    const worked = await inferencesFor(db, userId, ownerName);
    return worked.inferred.filter((i) => i.about.some((k) => keys.has(k))).slice(0, 30).map((i) => ({ key: i.key, kind: i.kind, text: i.text, because: i.because, sensitivity: i.sensitivity }));
  };

  const related = (map: Atlas, id: string) => {
    const names = new Map(map.nodes.map((n) => [n.id, n]));
    return map.edges
      .filter((e) => e.a === id || e.b === id)
      .map((e) => ({ other: names.get(e.a === id ? e.b : e.a), weight: e.weight }))
      .filter((r) => r.other)
      .slice(0, 12)
      .map((r) => ({ id: r.other!.id, name: r.other!.name, kind: r.other!.kind, weight: r.weight }));
  };

  // Every standing allowance, whether or not anything still mentions it, so each one can always be found and withdrawn.
  app.get('/atlas/allowed', async (req): Promise<AtlasNode[]> => {
    const user = await ctx.requireUser(req);
    const rows = await db.select().from(entities).where(and(eq(entities.userId, user.id), eq(entities.alwaysAllow, true), eq(entities.hidden, false))).orderBy(entities.name);
    return rows.map((e) => ({ id: e.id, name: e.name, kind: e.kind, factCount: 0, itemCount: 0, alwaysAllow: true }));
  });

  app.get<{ Params: { id: string } }>('/atlas/:id', async (req): Promise<EntityDetail> => {
    const user = await ctx.requireUser(req);
    if (req.params.id === ME_ID) {
      const mine = await ownerFacts(db, user.id);
      return {
        node: { id: ME_ID, name: 'Me', kind: 'person', factCount: mine.length, itemCount: 0, me: true },
        aliases: [],
        facts: mine.slice(0, 60).map((f) => ({ id: f.id, text: f.text, subject: f.subject, sensitivity: f.sensitivity })),
        items: [],
        related: related(await atlas(user.id), ME_ID),
        inferred: await workedOutAbout(user.id, user.name, [ME_ID]),
      };
    }
    const row = await find(user.id, req.params.id);
    const links = await db.select().from(entityLinks).where(eq(entityLinks.entityId, row.id));
    const factIds = links.filter((l) => l.targetKind === 'fact').map((l) => l.targetId);
    const itemIds = links.filter((l) => l.targetKind === 'item').map((l) => l.targetId);
    const factRows = factIds.length ? await db.select().from(facts).where(and(inArray(facts.id, factIds), isNull(facts.deletedAt))).orderBy(desc(facts.updatedAt)).limit(60) : [];
    const itemRows = itemIds.length
      ? await db.select({ i: items, source: connectors.name }).from(items).innerJoin(connectors, eq(connectors.id, items.connectorId)).where(inArray(items.id, itemIds)).orderBy(desc(items.sourceUpdatedAt)).limit(40)
      : [];
    return {
      node: { id: row.id, name: row.name, kind: row.kind, factCount: factIds.length, itemCount: itemIds.length, ...(row.alwaysAllow ? { alwaysAllow: true } : {}) },
      aliases: row.aliases,
      facts: factRows.map((f) => ({ id: f.id, text: f.text, subject: f.subject, sensitivity: f.sensitivity })),
      items: itemRows.map(({ i, source }) => ({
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
      })),
      related: related(await atlas(user.id), row.id),
      inferred: await workedOutAbout(user.id, user.name, [row.name, ...row.aliases]),
    };
  });

  // Rename, re-file, or take something off the map. Hidden entities stay hidden through rebuilds.
  app.patch<{ Params: { id: string } }>('/atlas/:id', async (req): Promise<AtlasNode> => {
    const user = await ctx.requireUser(req);
    if (req.params.id === ME_ID) throw new HttpError(400, 'invalid_input', 'Your own place on the map cannot be renamed or removed.');
    const row = await find(user.id, req.params.id);
    const patch = EntityPatch.parse(req.body);
    const set: Partial<typeof entities.$inferInsert> = {};
    if (patch.kind) set.kind = patch.kind;
    if (patch.hidden !== undefined) set.hidden = patch.hidden;
    // A standing allowance is the owner's word about privacy, not a correction to the map: it is saved on its own,
    // and taking something off the map withdraws it, so it cannot come back unseen later.
    const allow = patch.hidden ? false : patch.alwaysAllow;
    if (allow !== undefined && allow !== row.alwaysAllow) await db.update(entities).set({ alwaysAllow: allow }).where(eq(entities.id, row.id));
    if (patch.name && patch.name !== row.name) {
      if (!usableName(patch.name)) throw new HttpError(400, 'invalid_input', 'That name is too short or too generic to match safely.');
      const key = entityKey(patch.name);
      const clash = await db.select({ id: entities.id }).from(entities).where(and(eq(entities.userId, user.id), eq(entities.key, key))).limit(1);
      if (clash.length && clash[0]!.id !== row.id) throw new HttpError(409, 'already_exists', 'Something on the map already has that name.');
      set.name = patch.name;
      set.key = key;
      // The old name keeps matching, so nothing drops off the entity.
      set.aliases = [...new Set([...row.aliases, row.name])].slice(0, 6);
    }
    if (Object.keys(set).length) {
      await db.update(entities).set({ ...set, source: 'owner' }).where(eq(entities.id, row.id));
      await relink(user.id);
    }
    const [fresh] = (await nodes(user.id)).filter((n) => n.id === row.id);
    const allowed = allow ?? row.alwaysAllow;
    return fresh ?? { id: row.id, name: set.name ?? row.name, kind: set.kind ?? row.kind, factCount: 0, itemCount: 0, ...(allowed ? { alwaysAllow: true } : {}) };
  });
}
