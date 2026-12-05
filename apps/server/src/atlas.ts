import { z } from 'zod';

// The map of people, projects and topics: how entities are named, proposed and matched. No database here.

export const ENTITY_KINDS = ['person', 'project', 'topic', 'place', 'org'] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export interface EntityLike {
  id: string;
  name: string;
  aliases: string[];
}

/** Two spellings of the same name share a key, so an entity is never added twice. */
export const entityKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const GENERIC = new Set('you me work home health money finance project family travel food car house today tomorrow note notes inbox vault personal calendar mail email trello google'.split(' '));

/** A name worth putting on the map: long enough to match safely and not a generic word. */
export function usableName(name: string): boolean {
  const key = entityKey(name);
  return key.length >= 3 && key.length <= 60 && !GENERIC.has(key) && /[a-z]/.test(key);
}

/** A guess at the kind of thing a memory's subject is, when no model has said. */
export function guessKind(subject: string): EntityKind {
  return /^(?:\p{Lu}[\p{Ll}'’-]+)(?: \p{Lu}[\p{Ll}'’-]+)?$/u.test(subject.trim()) ? 'person' : 'topic';
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Builds one pass over a text that finds every entity named in it, by whole words, ignoring case.
 * Runs on the server, so private notes and mail are linked without being sent anywhere.
 */
export function buildMatcher(entities: EntityLike[]): (text: string) => Set<string> {
  const byName = new Map<string, string>();
  for (const e of entities) {
    for (const name of [e.name, ...e.aliases]) {
      const clean = name.trim().toLowerCase().replace(/\s+/g, ' ');
      if (usableName(clean) && !byName.has(clean)) byName.set(clean, e.id);
    }
  }
  if (byName.size === 0) return () => new Set();
  // Longest names first, so "Dana Reyes" wins over "Dana" where both could match.
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?<![A-Za-z0-9])(?:${names.map((n) => escape(n).replace(/ /g, '\\s+')).join('|')})(?![A-Za-z0-9])`, 'gi');
  return (text) => {
    const found = new Set<string>();
    for (const m of text.matchAll(pattern)) {
      const id = byName.get(m[0].toLowerCase().replace(/\s+/g, ' '));
      if (id) found.add(id);
    }
    return found;
  };
}

/**
 * The owner's standing allowances: says whether a text names a person or topic they allowed for good.
 * `applies` is false for a reply nobody asked for and for one that reads the web, where nothing private goes at all.
 */
export function standingAllowance(entities: (EntityLike & { alwaysAllow: boolean })[], applies: boolean): (text: string) => boolean {
  const open = applies ? entities.filter((e) => e.alwaysAllow) : [];
  if (open.length === 0) return () => false;
  const match = buildMatcher(open);
  return (text) => match(text).size > 0;
}

/** The people and topics a set of held-back texts name, the most-named first, so the owner can be offered them. */
export function topicsNamed(entities: EntityLike[], texts: string[], limit = 3): { id: string; name: string }[] {
  if (texts.length === 0 || entities.length === 0) return [];
  const match = buildMatcher(entities);
  const count = new Map<string, number>();
  for (const text of texts) for (const id of match(text)) count.set(id, (count.get(id) ?? 0) + 1);
  const names = new Map(entities.map((e) => [e.id, e.name]));
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || names.get(a[0])!.localeCompare(names.get(b[0])!))
    .slice(0, limit)
    .map(([id]) => ({ id, name: names.get(id)! }));
}

/** Pairs of entities that appear together, with how many things mention both. */
export function coOccurrence(links: { entityId: string; targetId: string }[]): { a: string; b: string; weight: number }[] {
  const byTarget = new Map<string, string[]>();
  for (const l of links) byTarget.set(l.targetId, [...(byTarget.get(l.targetId) ?? []), l.entityId]);
  const weight = new Map<string, number>();
  for (const ids of byTarget.values()) {
    // Something that names a crowd (a long newsletter) says little about any pair in it.
    if (ids.length < 2 || ids.length > 12) continue;
    const sorted = [...new Set(ids)].sort();
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) weight.set(`${sorted[i]}|${sorted[j]}`, (weight.get(`${sorted[i]}|${sorted[j]}`) ?? 0) + 1);
  }
  return [...weight].map(([k, w]) => ({ a: k.split('|')[0]!, b: k.split('|')[1]!, weight: w })).sort((x, y) => y.weight - x.weight);
}

/** The owner's place on the map. Not a stored entity: it is worked out from the memories that are about them. */
export const ME_ID = 'me';
export const isAboutOwner = (subject: string) => subject.trim().toLowerCase() === 'you';

/**
 * Lines from the owner to every entity on the map. Every memory is something the owner told her, whoever
 * it is about, so "Dana is my manager" joins the owner to Dana, weighted by how many memories name Dana.
 * An entity no memory names, found only in the owner's notes, cards, calendar or mail, gets a line marked
 * `source`, weighted by how many of those mention it, so the two kinds can be drawn differently.
 */
export function ownerEdges(links: { entityId: string; targetKind: 'fact' | 'item' }[]): { a: string; b: string; weight: number; source?: boolean }[] {
  const told = new Map<string, number>();
  const found = new Map<string, number>();
  for (const l of links) {
    const into = l.targetKind === 'fact' ? told : found;
    into.set(l.entityId, (into.get(l.entityId) ?? 0) + 1);
  }
  const byWeight = (x: { weight: number }, y: { weight: number }) => y.weight - x.weight;
  return [
    ...[...told].map(([id, w]) => ({ a: ME_ID, b: id, weight: w })).sort(byWeight),
    ...[...found].filter(([id]) => !told.has(id)).map(([id, w]) => ({ a: ME_ID, b: id, weight: w, source: true })).sort(byWeight),
  ];
}

// ---------- names inside memories ----------

/** Capitalised words that are not names: sentence openers, pronouns, months, days and the like. */
const NOT_A_NAME = new Set(
  `the this that these those there here my your his her their our its i he she they we you it a an and but or so if when while since after before until because although as at in on of for to from with by also both each every some any no not all most many one two three four five six seven eight nine ten
   owner user monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
   today tomorrow yesterday christmas easter thanksgiving mr mrs ms dr prof english spanish french german american british`.split(/\s+/),
);
const CAP_WORD = /\p{Lu}\p{Ll}[\p{L}'’-]*/u;
const NAME_RUN = new RegExp(`${CAP_WORD.source}(?: ${CAP_WORD.source}){0,2}`, 'gu');
const ALSO_CALLED = new RegExp(`^\\s*[,(]?\\s*(?:also called|also known as|known as|nicknamed|called|aka|a\\.k\\.a\\.)\\s+["“']?(${CAP_WORD.source})`, 'u');

export interface FoundName {
  name: string;
  kind: EntityKind;
  aliases: string[];
}

/**
 * The people and places named inside memories, found by their capital letters. A memory filed under the owner
 * ("has three children: Maya, Theo and Ines") names people who are nobody's subject, and a private memory
 * is never shown to the model that looks for entities, so without this they would never reach the map.
 * Runs on the server. "Maya (also called Mimi)" gives Maya the alias Mimi.
 */
export function namesInMemories(texts: string[]): FoundName[] {
  const found = new Map<string, FoundName & { opener: boolean }>();
  const aliasKeys = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(NAME_RUN)) {
      const at = m.index ?? 0;
      // Drop openers from the front of a run: "The Falcon" is Falcon, "After Lisbon" is Lisbon.
      const words = m[0].split(' ');
      let skipped = 0;
      while (words.length && NOT_A_NAME.has(words[0]!.toLowerCase())) skipped += words.shift()!.length + 1;
      while (words.length && NOT_A_NAME.has(words[words.length - 1]!.toLowerCase())) words.pop();
      const name = words.join(' ');
      if (!name || !usableName(name)) continue;
      const before = text.slice(0, at + skipped);
      // The first word of a sentence is capitalised whatever it is ("Prefers mornings"), so alone it proves nothing.
      const opener = words.length === 1 && /(?:^|[.!?]\s+)$/.test(before);
      const after = text.slice(at + m[0].length);
      const alias = ALSO_CALLED.exec(after)?.[1];
      const kind: EntityKind = /^\s+(?:project|launch|release|rollout|migration|initiative|programme|program)\b/i.test(after) ? 'project' : /\b(?:in|near|visit(?:ed|ing)?|(?:going|moved|moving|trip|flight|fly(?:ing)?|travell?ing|drive|driving) to)\s+$/i.test(before) ? 'place' : /\b(?:at|works? for|joined)\s+$/i.test(before) ? 'org' : 'person';
      const key = entityKey(name);
      const entry = found.get(key) ?? { name, kind, aliases: [], opener: true };
      entry.opener = entry.opener && opener;
      // A later mention can say more about what it is than the first did.
      if (entry.kind === 'person' && kind !== 'person') entry.kind = kind;
      if (alias && usableName(alias) && entityKey(alias) !== key && !entry.aliases.includes(alias)) {
        entry.aliases.push(alias);
        aliasKeys.add(entityKey(alias));
      }
      found.set(key, entry);
    }
  }
  return [...found.entries()].filter(([key, e]) => !e.opener && !aliasKeys.has(key)).map(([, { name, kind, aliases }]) => ({ name, kind, aliases }));
}

// ---------- people found in mail and on the calendar ----------

/** Mailbox names that belong to a system, not a person. */
const AUTOMATED = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|noreply|notifications?|newsletters?|news|mailer(?:-daemon)?|bounces?|info|hello|hi|support|help|team|billing|receipts?|orders?|updates?|alerts?|marketing|promo(?:tions)?|digest|account|accounts|security|service|admin|postmaster|calendar(?:-notification)?|invites?|jobs?|careers?)(?:[+\-_.].*)?$/i;
/** Words that show a display name is an organisation or a product, not a person. */
const NOT_A_PERSON = /\b(?:team|support|notifications?|newsletter|digest|via|from|at|the|inc|llc|ltd|corp|co|bank|airlines?|store|shop|club|group|service|services|news|daily|weekly|alerts?|billing|sales|careers|jobs|security|account|customer|app|hq)\b/i;
const NAME_WORD = /^\p{Lu}[\p{L}'’-]+$/u;

/**
 * A display name that reads as a person: two or three capitalised words ("Dana Reyes"), or "Reyes, Dana"
 * turned the right way round. One word alone is rejected: it is as likely to be a shop as a first name.
 */
export function personName(raw: string): string | null {
  let name = raw.replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+/g, ' ');
  const flipped = /^([^,]+),\s*([^,]+)$/.exec(name);
  if (flipped) name = `${flipped[2]} ${flipped[1]}`;
  if (name.length > 60 || name.includes('@') || NOT_A_PERSON.test(name)) return null;
  const words = name.split(' ');
  if (words.length < 2 || words.length > 3 || !words.every((w) => NAME_WORD.test(w))) return null;
  return name;
}

/** The people in one "From:" or "To:" line: a display name beside an address that is not a system's. */
function mailPeople(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?:"([^"]+)"|([^,<"]+?))\s*<([^>\s]+)>/g)) {
    const local = (m[3] ?? '').split('@')[0] ?? '';
    const name = AUTOMATED.test(local) ? null : personName(m[1] ?? m[2] ?? '');
    if (name) out.push(name);
  }
  return out;
}

/**
 * People worth adding to the map from mail and the calendar: whoever wrote to the owner, whoever the owner
 * wrote to, and whoever shares an event with them. Newsletters and system senders are left out, and so is
 * anyone seen only once. Works on the stored text of the owner's own items; nothing is sent anywhere.
 */
export function peopleFromSources(items: { kind: string; text: string }[], options: { minSeen?: number; max?: number; ownerName?: string } = {}): string[] {
  const owner = entityKey(options.ownerName ?? '');
  const seen = new Map<string, { name: string; count: number }>();
  for (const item of items) {
    const head = item.text.slice(0, 1500);
    let names: string[] = [];
    if (item.kind === 'email') {
      const sent = /^Sent by you\.$/m.test(head);
      const line = new RegExp(`^${sent ? 'To' : 'From'}: (.*)$`, 'm').exec(head)?.[1] ?? '';
      names = mailPeople(line);
    } else if (item.kind === 'event') {
      names = (/^With: (.*)$/m.exec(head)?.[1] ?? '').split(', ').map(personName).filter((n): n is string => n !== null);
    }
    for (const name of new Set(names)) {
      const key = entityKey(name);
      if (!usableName(name) || key === owner) continue;
      const entry = seen.get(key) ?? { name, count: 0 };
      entry.count += 1;
      seen.set(key, entry);
    }
  }
  return [...seen.values()]
    .filter((p) => p.count >= (options.minSeen ?? 2))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, options.max ?? 40)
    .map((p) => p.name);
}

/** True when two names share a whole word, so "Dana Reyes" from mail is not added beside an existing "Dana". */
export function sameNameish(a: string, b: string): boolean {
  const wa = entityKey(a).split(' ');
  const wb = new Set(entityKey(b).split(' '));
  return wa.some((w) => w.length >= 3 && wb.has(w));
}

// ---------- one thing entered twice ----------

export interface DuplicateCandidate {
  id: string;
  name: string;
  kind: EntityKind;
  aliases: string[];
  /** Ids the owner said are a different thing. */
  distinctFrom?: string[];
}

/** How many single-letter changes turn one word into the other, up to `max`; more than that is reported as max + 1. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return Math.min(prev[b.length]!, max + 1);
}

/** "Tomás" as "Tomas": an accent left off is the commonest way one name is written two ways. */
const unaccented = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** A name with a leading "the" and plural endings taken off, so "The Platform Reviews" reads as "platform review". */
const looseKey = (name: string) =>
  entityKey(unaccented(name))
    .split(' ')
    .filter((w, i) => !(i === 0 && w === 'the'))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');

/**
 * Pairs on the map that look like one thing entered twice, each with the reason in plain words. Only things of
 * the same kind are compared. A short name that could be short for two different longer ones ("Dana" beside
 * "Dana Reyes" and "Dana Kim") is left alone: nothing here can tell which. A pair the owner said is different
 * is never raised again. These are suggestions; nothing is merged without the owner.
 */
export function likelyDuplicates(all: DuplicateCandidate[], limit = 20): { a: string; b: string; reason: string }[] {
  const out: { a: string; b: string; reason: string }[] = [];
  const apart = (x: DuplicateCandidate, y: DuplicateCandidate) => (x.distinctFrom ?? []).includes(y.id) || (y.distinctFrom ?? []).includes(x.id);
  const words = new Map(all.map((e) => [e.id, entityKey(unaccented(e.name)).split(' ')]));
  // For each short name, the longer names of the same kind that contain all its words.
  const longerFor = new Map<string, DuplicateCandidate[]>();
  for (const short of all) {
    const sw = words.get(short.id)!;
    for (const long of all) {
      const lw = words.get(long.id)!;
      if (long.id === short.id || long.kind !== short.kind || lw.length <= sw.length) continue;
      if (sw.some((w) => w.length >= 3) && sw.every((w) => lw.includes(w))) longerFor.set(short.id, [...(longerFor.get(short.id) ?? []), long]);
    }
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const x = all[i]!;
      const y = all[j]!;
      if (x.kind !== y.kind || apart(x, y)) continue;
      const kx = entityKey(unaccented(x.name));
      const ky = entityKey(unaccented(y.name));
      let reason = '';
      const shared = [x.name, ...x.aliases].map(entityKey).find((k) => [y.name, ...y.aliases].map(entityKey).includes(k));
      if (shared) reason = 'Both are matched by the same name.';
      else if (looseKey(x.name) === looseKey(y.name)) reason = 'The same name, written slightly differently.';
      else if (longerFor.get(x.id)?.length === 1 && longerFor.get(x.id)![0]!.id === y.id) reason = `${x.name} may be short for ${y.name}.`;
      else if (longerFor.get(y.id)?.length === 1 && longerFor.get(y.id)![0]!.id === x.id) reason = `${y.name} may be short for ${x.name}.`;
      else if (words.get(x.id)!.length === words.get(y.id)!.length && Math.min(kx.length, ky.length) >= 5 && editDistance(kx, ky, kx.length >= 10 ? 2 : 1) <= (kx.length >= 10 ? 2 : 1)) reason = 'Spelled nearly the same.';
      if (reason) out.push({ a: x.id, b: y.id, reason });
    }
  }
  return out.slice(0, limit);
}

/** The names a merged entry goes by: everything either was called, except the name it keeps. */
export function mergedAliases(keep: { name: string; aliases: string[] }, drop: { name: string; aliases: string[] }, max = 12): string[] {
  const seen = new Set([entityKey(keep.name)]);
  const out: string[] = [];
  for (const name of [...keep.aliases, drop.name, ...drop.aliases]) {
    const key = entityKey(name);
    if (!usableName(name) || seen.has(key)) continue;
    seen.add(key);
    out.push(name.trim());
  }
  return out.slice(0, max);
}

export const EntityList = z.object({
  entities: z.array(z.object({ name: z.string(), kind: z.enum(ENTITY_KINDS), aliases: z.array(z.string()) })),
});

export const ENTITIES_SYSTEM = `You build the index of a personal assistant's memory: the people, projects, topics, places and organisations that matter in one person's life. You output JSON only.

From the facts and titles given, list the entities worth having on a map of this person's world. An entity belongs if it is named more than once, or is clearly important (a family member, a manager, a current project, a recurring commitment).

Each entity has:
- name: the fullest natural name used ("Dana Reyes", "Platform review", "Lisbon trip"). Title case for people, places and organisations; as written for projects.
- kind: "person", "project", "topic", "place" or "org".
- aliases: other ways the same thing is written in the input (a first name alone, an abbreviation). Only add an alias that is unlikely to mean anything else; never a common word. Empty list if none.

Do not list the owner themselves, generic words ("work", "meeting", "email"), dates, or one-off things. Merge duplicates. At most 60 entities; fewer is better than padding.`;

export function entitiesPrompt(input: { facts: { subject: string; text: string }[]; titles: { kind: string; place: string; title: string }[] }): string {
  const facts = input.facts.length ? input.facts.map((f) => `- [${f.subject}] ${f.text}`).join('\n') : '(none)';
  const titles = input.titles.length ? input.titles.map((t) => `- ${t.kind} in "${t.place}": ${t.title}`).join('\n') : '(none)';
  return `Facts the owner has told the assistant:\n${facts}\n\nTitles of their notes, cards and events:\n${titles}\n\nReturn the entities.`;
}

export const WEEK_INSTRUCTIONS = `They asked for a review of their week. You are given what changed in memory over the last seven days, what they talked to you about, and what is on their calendar and due in the week ahead.

Write a short, honest review in your own voice, in three parts with no headings: what the week was actually about (the two or three threads that took their attention); anything that looks stuck, slipping or in tension (a card overdue for a while, a commitment with no time on the calendar, two things that collide); and what you would put first next week, with one concrete suggestion. Notice patterns rather than listing items. If there is too little to go on, say so plainly instead of padding.`;
