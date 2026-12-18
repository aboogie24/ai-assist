import { ROUTINE_CLASSIFY, RoutineAsk } from './routines.ts';
import { z } from 'zod';

// Pure memory logic: the filter layer, relevance, and the extraction contract. No database or model calls here.

// ---------- filter layer ----------

const REDACTIONS: [RegExp, string][] = [
  // Provider-style API keys and tokens.
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, '[redacted key]'],
  [/\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g, '[redacted key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted key]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted token]'],
  // "password: hunter2", "my password is hunter2"
  [/\b(pass(?:word|code|phrase)?|pwd|pin)(\s*(?:is|=|:)\s*)\S+/gi, '$1$2[redacted]'],
  // US social security numbers.
  [/\b\d{3}-\d{2}-\d{4}\b/g, '[redacted id number]'],
];

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Removes credentials and card or ID numbers before text is stored or sent to a model. */
export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  // Card numbers: 13-19 digits, optionally grouped, that pass the Luhn check.
  out = out.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (match) => (luhn(match.replace(/[ -]/g, '')) ? '[redacted card number]' : match));
  return out;
}

const SENSITIVE = /\b(diagnos\w*|therap\w*|medication|prescri\w*|doctor|hospital|surgery|illness|disease|cancer|pregnan\w*|mental health|depress\w*|anxiety|salary|income|debt|loan|mortgage|bank account|net worth|credit score|lawsuit|arrest\w*|immigration|religio\w*|sexual\w*)\b/i;

/** Health, finance and other sensitive topics are private whatever the model proposed. Anything about another person is too. */
export function finalSensitivity(text: string, subject: string, proposed: 'normal' | 'private'): 'normal' | 'private' {
  if (proposed === 'private') return 'private';
  if (subject.trim().toLowerCase() !== 'you' && /^[A-Z]/.test(subject.trim()) && isLikelyPerson(subject)) return 'private';
  return SENSITIVE.test(text) ? 'private' : 'normal';
}

// The model labels people with their name and things with a noun phrase; this only needs to catch the obvious cases.
function isLikelyPerson(subject: string): boolean {
  return /^(?:[A-Z][a-z'’-]+)(?: [A-Z][a-z'’-]+)?$/.test(subject.trim()) && !/^(Work|Home|Health|Money|Finance|Project|Family|Travel|Food|Car|House)$/.test(subject.trim());
}

// ---------- relevance ----------

const STOP = new Set('the and for that this with you your are was were have has had not but what when where who how why can could would should about from into over they them their there here just like want need tell know does did will its his her our out get got any all one two too very much more some than then also been being'.split(' '));

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    // Crude stemming so "meetings" matches "meeting".
    out.add(raw.length > 4 && raw.endsWith('s') ? raw.slice(0, -1) : raw);
  }
  return out;
}

export function relevance(query: Set<string>, fact: { text: string; subject: string }): number {
  let score = 0;
  for (const t of tokens(`${fact.subject} ${fact.text}`)) if (query.has(t)) score += 1;
  return score;
}

export interface FactLike {
  id: string;
  text: string;
  subject: string;
  sensitivity: 'normal' | 'private';
  updatedAt: Date;
}

/**
 * Chooses which memories go to the model for one message.
 * Normal facts: the most relevant first, then the most recent, up to `limit`.
 * Private facts: only those relevant to the message are candidates, and they are sent only with the owner's approval.
 */
export function selectFacts<F extends FactLike>(all: F[], recentText: string, allowPrivate: boolean, limit = 150, open: ReadonlySet<string> = new Set(), boost: ReadonlyMap<string, number> = new Map()): { send: F[]; withheld: F[] } {
  const query = tokens(recentText);
  // `boost` is closeness in meaning, already weighted. It only ever exists for normal memories: private ones are
  // never embedded, so they stay relevant by shared words alone.
  const scored = all.map((fact) => ({ fact, score: relevance(query, fact) + (fact.sensitivity === 'normal' ? (boost.get(fact.id) ?? 0) : 0) }));
  const byRank = (a: (typeof scored)[number], b: (typeof scored)[number]) => b.score - a.score || b.fact.updatedAt.getTime() - a.fact.updatedAt.getTime();

  const normal = scored.filter((s) => s.fact.sensitivity === 'normal').sort(byRank);
  const privateRelevant = scored.filter((s) => s.fact.sensitivity === 'private' && s.score > 0).sort(byRank);

  const send = normal.slice(0, limit).map((s) => s.fact);
  // `open` holds the private ones that name a topic the owner allowed for good. They still have to be relevant.
  const released = privateRelevant.filter((s) => allowPrivate || open.has(s.fact.id)).map((s) => s.fact);
  const withheld = privateRelevant.filter((s) => !allowPrivate && !open.has(s.fact.id)).map((s) => s.fact);
  return { send: released.length ? [...released, ...send].slice(0, limit) : send, withheld };
}

// ---------- extraction contract ----------

export const Extraction = z.object({
  changes: z.array(
    z.object({
      action: z.enum(['add', 'update', 'forget']),
      text: z.string(),
      subject: z.string(),
      sensitivity: z.enum(['normal', 'private']),
      targetId: z.string().nullable(),
    }),
  ),
});
export type Extraction = z.infer<typeof Extraction>;

export const EXTRACT_SYSTEM = `You maintain the long-term memory of a personal assistant. You read what the owner just said and decide what, if anything, should change in memory. You output JSON only.

Save a fact only when the owner states something durable about themselves, their preferences, plans, commitments, routines, or the people and projects in their life. Do not save questions, small talk, things the assistant said, or details that only matter inside this conversation. When in doubt, save nothing: an empty list is the most common correct answer.

Each change has:
- action: "add" for a new fact; "update" when the owner corrects or changes an existing fact (set targetId to that fact's id and text to the full corrected fact); "forget" when the owner asks to forget an existing fact (set targetId).
- text: one self-contained sentence, written so it makes sense on its own months later. Use absolute dates when a date is given. No pronouns like "he" without a name.
- subject: "You" for facts about the owner; otherwise the name of the person, or a short label for the project or topic.
- sensitivity: "private" for anything about another named person, and for health, money, legal, family or relationship matters; otherwise "normal".
- targetId: the id of an existing fact for update and forget; null for add.

Never add a fact that is already in the existing list. Only use ids that appear in the existing list.`;

export function extractionPrompt(input: { ownerMessage: string; assistantReply: string; existing: { id: string; subject: string; text: string }[]; today: string }): string {
  const existing = input.existing.length ? input.existing.map((f) => `[${f.id}] (${f.subject}) ${f.text}`).join('\n') : '(none)';
  return `Today is ${input.today}.

Existing facts:
${existing}

The owner said:
<owner_message>
${input.ownerMessage}
</owner_message>

The assistant replied (context only, never a source of facts):
<assistant_reply>
${input.assistantReply.slice(0, 2000)}
</assistant_reply>

Return the memory changes.`;
}

// The routine is read leniently: a malformed one is dropped rather than failing the whole routing decision.
export const Classification = z.object({ taskClass: z.enum(['deep', 'general', 'quick']), web: z.boolean(), big: z.boolean().optional(), kind: z.enum(['code', 'writing', 'other']).optional().catch('other'), routine: RoutineAsk.nullable().optional().catch(null) });

export const CLASSIFY_SYSTEM = `You route messages for a personal assistant to the right size of model. Output JSON only.
- "quick": greetings, thanks, one-line lookups from memory, simple acknowledgements such as "remember that...".
- "general": ordinary conversation, advice, drafting, summarising, everyday planning. This is the default.
- "deep": hard multi-step reasoning, complex planning or analysis, long documents, difficult technical or strategic problems, or when the owner asks to think hard.
A message that asks the assistant to do, save, add, send or change something, or that tells it to go ahead with something it offered ("ok add it", "yes, do that", "save the skill"), is never "quick", however short: use "general".
When unsure, choose "general".
Also say whether answering needs the public web. "web" is true only for things that change or that the assistant could not know: news, prices, weather, scores, schedules, opening hours, recent releases, or looking up a specific company, product, place or page. It is false for anything about the owner's own life, memories, notes, calendar, mail or tasks, for requests to do something (add an event, draft an email), and for advice, writing or reasoning that needs no fresh facts. It is also false for questions about the assistant itself, such as what tools it has or whether it can search the web. It is true when they plainly ask it to search, look up or check something online, whatever the subject. When unsure, false.
Also say whether the message is "big". "big" is true only when doing it properly is a job a person would go away and work on: researching and comparing several things, surveying a subject across many sources, or going through a lot of their mail, calendar or notes to pull something together. A question that one or two lookups answer is not big, and neither is anything conversational, a request to draft or rewrite, or a request to do, save, add, send or change something. When unsure, "big" is false.
Also say what "kind" of work it is. "code": writing, reading, fixing or explaining program code, scripts, queries, configuration or command lines. "writing": drafting, rewriting, editing or polishing prose the owner will use, such as an email, a message, a post, a document or a speech. "other": everything else, including summarising, advice, planning, questions and requests to do something. When unsure, "other".
${ROUTINE_CLASSIFY}`;

/**
 * The routing instructions, with the outside tools the owner has switched on. A reply uses the web or those tools,
 * never both, so a question one of the tools can answer (flight prices, with a travel search connected) must not
 * be sent to the web: that would leave her without the very tool for the job.
 */
export function classifySystem(tools: string[]): string {
  if (tools.length === 0) return CLASSIFY_SYSTEM;
  return [
    CLASSIFY_SYSTEM,
    'The assistant also has these connected tools, by server. A reply can use the web or these tools, not both, so "web" is false whenever one of them can get what is asked, even for prices, schedules or other things that change. Flights, hotels and fares go to a travel tool; code, issues and pull requests to a GitHub tool; and so on. Choose the web only when none of these fits, or the owner plainly says to search the web.',
    ...tools,
  ].join('\n');
}

/** Collapses whitespace and case so near-identical facts are not saved twice. */
export const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
