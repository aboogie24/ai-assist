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
  return /^(?:[A-Z][a-z'’-]+)(?: [A-Z][a-z'’-]+)?$/.test(subject.trim()) ? 'person' : 'topic';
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
