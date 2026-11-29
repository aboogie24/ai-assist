import { namesInMemories } from './atlas.ts';

// Working things out from memory, with no database and no model in it.
//
// Step one reads relationships that memories state outright ("Rosa is my mother", "my children are Maya and Theo",
// "I report to Dana"). Step two applies rules to them until nothing new follows ("Rosa is Maya's grandmother").
// Everything inferred carries the statements it came from, so it can be explained and, if wrong, rejected.
// It all runs on the server, so private memories take part without being shown to anyone.

/** `a` is the <type> of `b`. People are named by a key: "me" for the owner, otherwise the lower-cased name. */
export type RelType =
  | 'parent'
  | 'sibling'
  | 'partner'
  | 'grandparent'
  | 'great_grandparent'
  | 'auntuncle'
  | 'cousin'
  | 'parent_in_law'
  | 'sibling_in_law'
  | 'manager'
  | 'skip_manager'
  | 'colleague';

const SYMMETRIC = new Set<RelType>(['sibling', 'partner', 'cousin', 'sibling_in_law', 'colleague']);

export interface Relation {
  key: string;
  a: string;
  type: RelType;
  b: string;
  stated: boolean;
  /** Private when any memory it rests on is private. */
  sensitivity: 'normal' | 'private';
  /** The memories it rests on. */
  factIds: string[];
  /** For an inferred one: the keys of the two relations it follows from. */
  from: string[];
  updatedAt: Date;
}

export interface FactIn {
  id: string;
  subject: string;
  text: string;
  sensitivity: 'normal' | 'private';
  updatedAt: Date;
  createdAt?: Date;
}

type Gender = 'f' | 'm';
/** A word a memory might use, and what it says: who is what to whom, and sometimes a gender. */
interface Word {
  type: RelType;
  /** True when the word names the other end: "my son" makes the owner the parent, not the son. */
  flip?: boolean;
  gender?: Gender;
}

const WORDS: Record<string, Word> = {
  mother: { type: 'parent', gender: 'f' }, mom: { type: 'parent', gender: 'f' }, mum: { type: 'parent', gender: 'f' }, mama: { type: 'parent', gender: 'f' },
  father: { type: 'parent', gender: 'm' }, dad: { type: 'parent', gender: 'm' }, papa: { type: 'parent', gender: 'm' },
  parent: { type: 'parent' },
  son: { type: 'parent', flip: true, gender: 'm' }, daughter: { type: 'parent', flip: true, gender: 'f' },
  child: { type: 'parent', flip: true }, kid: { type: 'parent', flip: true },
  sister: { type: 'sibling', gender: 'f' }, brother: { type: 'sibling', gender: 'm' }, sibling: { type: 'sibling' },
  wife: { type: 'partner', gender: 'f' }, husband: { type: 'partner', gender: 'm' },
  partner: { type: 'partner' }, spouse: { type: 'partner' }, fiancee: { type: 'partner', gender: 'f' }, fiance: { type: 'partner', gender: 'm' },
  girlfriend: { type: 'partner', gender: 'f' }, boyfriend: { type: 'partner', gender: 'm' },
  grandmother: { type: 'grandparent', gender: 'f' }, grandma: { type: 'grandparent', gender: 'f' }, granny: { type: 'grandparent', gender: 'f' }, nana: { type: 'grandparent', gender: 'f' },
  grandfather: { type: 'grandparent', gender: 'm' }, grandpa: { type: 'grandparent', gender: 'm' }, grandparent: { type: 'grandparent' },
  grandson: { type: 'grandparent', flip: true, gender: 'm' }, granddaughter: { type: 'grandparent', flip: true, gender: 'f' },
  grandchild: { type: 'grandparent', flip: true }, grandkid: { type: 'grandparent', flip: true },
  aunt: { type: 'auntuncle', gender: 'f' }, auntie: { type: 'auntuncle', gender: 'f' }, uncle: { type: 'auntuncle', gender: 'm' },
  niece: { type: 'auntuncle', flip: true, gender: 'f' }, nephew: { type: 'auntuncle', flip: true, gender: 'm' },
  cousin: { type: 'cousin' },
  'mother-in-law': { type: 'parent_in_law', gender: 'f' }, 'father-in-law': { type: 'parent_in_law', gender: 'm' },
  'sister-in-law': { type: 'sibling_in_law', gender: 'f' }, 'brother-in-law': { type: 'sibling_in_law', gender: 'm' },
  manager: { type: 'manager' }, boss: { type: 'manager' }, supervisor: { type: 'manager' },
  report: { type: 'manager', flip: true }, 'direct report': { type: 'manager', flip: true },
  colleague: { type: 'colleague' }, coworker: { type: 'colleague' }, 'co-worker': { type: 'colleague' }, teammate: { type: 'colleague' },
};
const PLURAL: Record<string, string> = { children: 'child', kids: 'kid', sons: 'son', daughters: 'daughter', sisters: 'sister', brothers: 'brother', siblings: 'sibling', grandchildren: 'grandchild', grandkids: 'grandkid', cousins: 'cousin', nieces: 'niece', nephews: 'nephew', reports: 'report' };

/** What each relation is called, from `a`'s side, by gender when it is known. */
const LABEL: Record<RelType, [female: string, male: string, either: string]> = {
  parent: ['mother', 'father', 'parent'],
  sibling: ['sister', 'brother', 'sibling'],
  partner: ['wife', 'husband', 'partner'],
  grandparent: ['grandmother', 'grandfather', 'grandparent'],
  great_grandparent: ['great-grandmother', 'great-grandfather', 'great-grandparent'],
  auntuncle: ['aunt', 'uncle', 'aunt or uncle'],
  cousin: ['cousin', 'cousin', 'cousin'],
  parent_in_law: ['mother-in-law', 'father-in-law', 'parent-in-law'],
  sibling_in_law: ['sister-in-law', 'brother-in-law', 'sibling-in-law'],
  manager: ['manager', 'manager', 'manager'],
  skip_manager: ["manager's manager", "manager's manager", "manager's manager"],
  colleague: ['colleague', 'colleague', 'colleague'],
};
/** The same relation named from `b`'s side. */
const INVERSE: Record<RelType, [female: string, male: string, either: string]> = {
  parent: ['daughter', 'son', 'child'],
  sibling: LABEL.sibling,
  partner: LABEL.partner,
  grandparent: ['granddaughter', 'grandson', 'grandchild'],
  great_grandparent: ['great-granddaughter', 'great-grandson', 'great-grandchild'],
  auntuncle: ['niece', 'nephew', 'niece or nephew'],
  cousin: LABEL.cousin,
  parent_in_law: ['daughter-in-law', 'son-in-law', 'child-in-law'],
  sibling_in_law: LABEL.sibling_in_law,
  manager: ['report', 'report', 'report'],
  skip_manager: ['report once removed', 'report once removed', 'report once removed'],
  colleague: LABEL.colleague,
};

export const relationKey = (a: string, type: RelType, b: string) => (SYMMETRIC.has(type) && a > b ? `${type}:${b}:${a}` : `${type}:${a}:${b}`);
const personKey = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const NAME = "\\p{Lu}\\p{Ll}[\\p{L}'’-]*(?: \\p{Lu}\\p{Ll}[\\p{L}'’-]*)?";
const WORD_ALT = Object.keys(WORDS).sort((x, y) => y.length - x.length).map((w) => w.replace(/-/g, '[- ]')).join('|');
const PLURAL_ALT = Object.keys(PLURAL).join('|');
/** The entry for a word as it was written: "Mother", "mother in law" and "mother-in-law" all find theirs. */
const wordOf = (raw: string): Word | undefined => {
  const w = raw.toLowerCase().replace(/\s+/g, ' ');
  return WORDS[w] ?? WORDS[w.replace(/ /g, '-')] ?? WORDS[w.replace(/-/g, ' ')];
};

export interface Known {
  relations: Relation[];
  /** How each person's name is written. */
  names: Map<string, string>;
  genders: Map<string, Gender>;
  /** Roughly when each person was born, from a stated age and the date it was true. */
  births: Map<string, { year: number; age: number; asOf: Date; factId: string; sensitivity: 'normal' | 'private' }>;
}

/** Reads the relationships and ages that memories state outright. */
export function readStated(facts: FactIn[], ownerName: string): Known {
  const names = new Map<string, string>([['me', 'you']]);
  const genders = new Map<string, Gender>();
  const births: Known['births'] = new Map();
  const found = new Map<string, Relation>();
  const ownerKey = personKey(ownerName);
  // "my", "the owner's", or the owner's own name all mean the owner.
  const owner = ownerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Case is matched exactly everywhere, because a capital letter is what marks a name.
  const MINE = `(?:[Mm]y|[Oo]ur|[Tt]he owner['’]s${owner ? `|${owner}['’]s` : ''})`;
  const I_HAVE = `(?:I have|[Ww]e have|[Tt]he owner has${owner ? `|${owner} has` : ''})`;

  const who = (name: string): string => {
    const key = personKey(name);
    if (key === ownerKey || key === 'the owner' || key === 'i') return 'me';
    if (!names.has(key)) names.set(key, name.trim());
    return key;
  };

  for (const fact of facts) {
    const text = fact.text;
    /** Records "`named` is the <word> of `other`", turned round when the word names the other end. */
    const state = (named: string, word: Word | undefined, other: string) => {
      if (!word || named === other) return;
      if (word.gender) genders.set(named, word.gender);
      const [a, b] = word.flip ? [other, named] : [named, other];
      const key = relationKey(a, word.type, b);
      const seen = found.get(key);
      if (seen) {
        if (!seen.factIds.includes(fact.id)) seen.factIds.push(fact.id);
        if (fact.sensitivity === 'private') seen.sensitivity = 'private';
        return;
      }
      found.set(key, { key, a, type: word.type, b, stated: true, sensitivity: fact.sensitivity, factIds: [fact.id], from: [], updatedAt: fact.updatedAt });
    };

    // "Rosa is my mother", "Rosa is Maya's aunt"
    for (const m of text.matchAll(new RegExp(`(${NAME}) (?:is|was) (?:${MINE}|(${NAME})['’]s) (?:\\w+ ){0,2}?(${WORD_ALT})\\b`, 'gu'))) state(who(m[1]!), wordOf(m[3]!), m[2] ? who(m[2]) : 'me');
    // "my mother Rosa", "my mother is Rosa", "my wife, Ana", "Maya's aunt Rosa"
    for (const m of text.matchAll(new RegExp(`(?:\\b${MINE}|(${NAME})['’]s) (${WORD_ALT}),? (?:is |was |named |called )?(${NAME})`, 'gu'))) state(who(m[3]!), wordOf(m[2]!), m[1] ? who(m[1]) : 'me');
    // "I have three children: Maya (also called Mimi), age 9, Theo and Ines", "Dana has two sons, Leo and Sam"
    for (const m of text.matchAll(new RegExp(`(?:\\b${I_HAVE}|\\b${MINE}|(${NAME}) has|(${NAME})['’]s) (?:[\\w-]+ ){0,3}?(${PLURAL_ALT})\\b[:,]?\\s*(?:are |named |called )?([^.;]*)`, 'gu'))) {
      const other = m[1] ?? m[2];
      const word = WORDS[PLURAL[m[3]!.toLowerCase()]!];
      for (const n of namesInMemories([`: ${m[4] ?? ''}`])) state(who(n.name), word, other ? who(other) : 'me');
    }
    // "I report to Dana", "Marcus reports to Dana", "Dana manages Marcus"
    for (const m of text.matchAll(new RegExp(`(?:\\b(I|The owner)|(${NAME})) reports? to (${NAME})`, 'gu'))) state(who(m[3]!), WORDS.manager, m[2] ? who(m[2]) : 'me');
    for (const m of text.matchAll(new RegExp(`(${NAME}) manages (?:(me|the owner)|(${NAME}))\\b`, 'gu'))) state(who(m[1]!), WORDS.manager, m[3] ? who(m[3]) : 'me');
    // "Ana and Leo are married", "Maya and Theo are siblings", "I am married to Ana"
    for (const m of text.matchAll(new RegExp(`(${NAME}) and (${NAME}) are (married|partners|siblings|brothers|sisters|cousins|colleagues)`, 'gu'))) {
      const word = m[3] === 'married' || m[3] === 'partners' ? WORDS.partner : WORDS[PLURAL[m[3]!] ?? m[3]!.replace(/s$/, '')];
      state(who(m[1]!), word, who(m[2]!));
    }
    for (const m of text.matchAll(new RegExp(`(?:\\b(I am|The owner is)|(${NAME}) is) married to (${NAME})`, 'gu'))) state(who(m[3]!), WORDS.partner, m[2] ? who(m[2]) : 'me');

    // Ages: "Maya (also called Mimi), age 9", "Theo is 5 years old", with "as of <date>" when the memory says so.
    const stamp = /\bas of ([A-Z][a-z]+ \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
    const asOf = stamp && !Number.isNaN(new Date(stamp).getTime()) ? new Date(stamp) : (fact.createdAt ?? fact.updatedAt);
    // "is 5" alone could be anything ("Dana is 3 hours late"), so it counts only as "age 5", "aged 5" or "5 years old".
    const AGE = `(${NAME})(?: \\([^)]*\\))?,? (?:(?:who )?is )?(?:(?:now )?aged? (\\d{1,3})\\b|(\\d{1,3}) years? old)`;
    for (const m of text.matchAll(new RegExp(AGE, 'gu'))) {
      const age = Number(m[2] ?? m[3]);
      if (age > 120 || /^(?:The|This|It|She|He|They|I)$/.test(m[1]!)) continue;
      births.set(who(m[1]!), { year: asOf.getFullYear() - age, age, asOf, factId: fact.id, sensitivity: fact.sensitivity });
    }
  }
  return { relations: [...found.values()], names, genders, births };
}

/** One rule: when `x` is the <first> of `y` and `y` is the <second> of `z`, then `x` is the <then> of `z`. */
interface Rule {
  first: RelType;
  second: RelType;
  then: RelType;
  /** The second premise is read backwards: `z` is the <second> of `y`. */
  secondBackwards?: boolean;
  firstBackwards?: boolean;
}

/**
 * The rules. Each reads as a sentence, and adding one here is all it takes to teach her another kind of inference.
 * Rules that could be wrong for ordinary families are left out on purpose: a partner's child is not assumed to be
 * yours, and a sibling's parent is not assumed to be yours, because step-families and half-siblings are common.
 */
export const RULES: Rule[] = [
  // My parent's parent is my grandparent.
  { first: 'parent', second: 'parent', then: 'grandparent' },
  // My grandparent's parent is my great-grandparent.
  { first: 'parent', second: 'grandparent', then: 'great_grandparent' },
  // Two children of the same parent are siblings.
  { first: 'parent', firstBackwards: true, second: 'parent', then: 'sibling' },
  // My parent's sibling is my aunt or uncle.
  { first: 'sibling', second: 'parent', then: 'auntuncle' },
  // My aunt or uncle's child is my cousin.
  { first: 'parent', firstBackwards: true, second: 'auntuncle', then: 'cousin' },
  // My partner's parent is my parent-in-law.
  { first: 'parent', second: 'partner', then: 'parent_in_law' },
  // My partner's sibling is my sibling-in-law.
  { first: 'sibling', second: 'partner', then: 'sibling_in_law' },
  // My manager's manager is my manager once removed.
  { first: 'manager', second: 'manager', then: 'skip_manager' },
  // Two people with the same manager are colleagues.
  { first: 'manager', firstBackwards: true, second: 'manager', then: 'colleague' },
];

/** Applies the rules to what was stated until nothing new follows. Rejected keys are never produced again. */
export function infer(stated: Relation[], rejected: ReadonlySet<string> = new Set(), maxRounds = 4): Relation[] {
  const all = new Map(stated.map((r) => [r.key, r]));
  // Every relation both ways round, so a rule can walk it in either direction.
  const edges = (type: RelType, backwards: boolean) => {
    const out: { from: string; to: string; rel: Relation }[] = [];
    for (const r of all.values()) {
      if (r.type !== type) continue;
      if (!backwards || SYMMETRIC.has(type)) out.push({ from: r.a, to: r.b, rel: r });
      if (backwards || SYMMETRIC.has(type)) out.push({ from: r.b, to: r.a, rel: r });
    }
    return out;
  };
  for (let round = 0; round < maxRounds; round++) {
    const fresh: Relation[] = [];
    for (const rule of RULES) {
      const seconds = edges(rule.second, Boolean(rule.secondBackwards));
      for (const one of edges(rule.first, Boolean(rule.firstBackwards))) {
        for (const two of seconds) {
          if (one.to !== two.from || one.from === two.to || one.rel === two.rel) continue;
          const key = relationKey(one.from, rule.then, two.to);
          if (all.has(key) || rejected.has(key) || fresh.some((f) => f.key === key)) continue;
          // The reverse of a one-way relation already known (a parent is not also their child's child).
          if (!SYMMETRIC.has(rule.then) && all.has(relationKey(two.to, rule.then, one.from))) continue;
          fresh.push({
            key,
            a: SYMMETRIC.has(rule.then) && one.from > two.to ? two.to : one.from,
            type: rule.then,
            b: SYMMETRIC.has(rule.then) && one.from > two.to ? one.from : two.to,
            stated: false,
            sensitivity: one.rel.sensitivity === 'private' || two.rel.sensitivity === 'private' ? 'private' : 'normal',
            factIds: [...new Set([...one.rel.factIds, ...two.rel.factIds])],
            from: [one.rel.key, two.rel.key],
            updatedAt: one.rel.updatedAt > two.rel.updatedAt ? one.rel.updatedAt : two.rel.updatedAt,
          });
        }
      }
    }
    if (fresh.length === 0) break;
    for (const f of fresh) all.set(f.key, f);
  }
  return [...all.values()].filter((r) => !r.stated);
}

const pick = (labels: [string, string, string], gender: Gender | undefined) => (gender === 'f' ? labels[0] : gender === 'm' ? labels[1] : labels[2]);

/** A relation in words: "Rosa is Maya's grandmother". The owner is "you". */
export function sentence(r: Relation, known: Pick<Known, 'names' | 'genders'>): string {
  const name = (k: string) => known.names.get(k) ?? k;
  const subject = r.a === 'me' ? 'You are' : `${name(r.a)} is`;
  const whose = r.b === 'me' ? 'your' : `${name(r.b)}’s`;
  return `${subject} ${whose} ${pick(LABEL[r.type], known.genders.get(r.a))}`;
}
/** The same relation from the other side: "Maya is Rosa's granddaughter". */
export function inverseSentence(r: Relation, known: Pick<Known, 'names' | 'genders'>): string {
  const name = (k: string) => known.names.get(k) ?? k;
  const subject = r.b === 'me' ? 'You are' : `${name(r.b)} is`;
  const whose = r.a === 'me' ? 'your' : `${name(r.a)}’s`;
  return `${subject} ${whose} ${pick(INVERSE[r.type], known.genders.get(r.b))}`;
}

export interface Inference {
  key: string;
  kind: 'relation' | 'age';
  /** The conclusion, both ways round where that helps find it: "Rosa is Maya's grandmother; Maya is Rosa's granddaughter." */
  text: string;
  /** The statements it follows from, in words. */
  because: string[];
  sensitivity: 'normal' | 'private';
  factIds: string[];
  /** The people it is about, as person keys. */
  about: string[];
  updatedAt: Date;
}

/** Everything that follows from the memories, in words, with the reasons. */
export function workOut(facts: FactIn[], ownerName: string, rejected: ReadonlySet<string> = new Set(), now = new Date()): { known: Known; stated: Relation[]; inferred: Inference[] } {
  const known = readStated(facts, ownerName);
  const derived = infer(known.relations, rejected);
  const byKey = new Map([...known.relations, ...derived].map((r) => [r.key, r]));
  const inferred: Inference[] = derived.map((r) => ({
    key: r.key,
    kind: 'relation',
    text: SYMMETRIC.has(r.type) ? `${sentence(r, known)}.` : `${sentence(r, known)}; ${inverseSentence(r, known).replace(/^You are/, 'you are')}.`,
    because: r.from.map((k) => byKey.get(k)).filter((x) => x !== undefined).map((p) => sentence(p, known)),
    sensitivity: r.sensitivity,
    factIds: r.factIds,
    about: [r.a, r.b],
    updatedAt: r.updatedAt,
  }));
  // An age is true on one day. What stays true is roughly when someone was born, and from that, their age now.
  for (const [who, birth] of known.births) {
    const key = `age:${who}`;
    if (rejected.has(key)) continue;
    const name = known.names.get(who) ?? who;
    const ageNow = now.getFullYear() - birth.year;
    const months = (now.getTime() - birth.asOf.getTime()) / (30.44 * 86_400_000);
    const said = `${name} was ${birth.age} as of ${birth.asOf.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}`;
    inferred.push({
      key,
      kind: 'age',
      text: months < 9 ? `${name} was born around ${birth.year}, and is about ${birth.age} now.` : `${name} was born around ${birth.year}, so is about ${ageNow - 1} or ${ageNow} now, not ${birth.age}.`,
      because: [said],
      sensitivity: birth.sensitivity,
      factIds: [birth.factId],
      about: [who],
      updatedAt: birth.asOf,
    });
  }
  return { known, stated: known.relations, inferred };
}
