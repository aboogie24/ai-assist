import { BOARD_LIMITS, type CheckItem } from '@ai-assist/core';
import type { ClientTool } from '@ai-assist/router';
import { z } from 'zod';
import { wallTime } from './tasks.ts';

// The owner's own board, with no database in it: how a list or board is found by the name she was given, how
// cards are ordered, the three tools she has for it in a conversation, and what she is told about it in a reply.

const When = z.string().regex(/^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/, 'Use YYYY-MM-DDTHH:MM, or YYYY-MM-DD for a day with no time.');
const WhenOrNone = z.string().regex(/^(none|\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?)$/, 'Use YYYY-MM-DDTHH:MM, YYYY-MM-DD for a day with no time, or "none".');
const Name = z.string().trim().min(1).max(BOARD_LIMITS.name);
const Step = z.string().trim().min(1).max(BOARD_LIMITS.checkItem);
const Steps = z.array(Step).min(1).max(BOARD_LIMITS.checklist);

export const ADD_CARD = 'board_add_card';
export const UPDATE_CARD = 'board_update_card';
export const LIST_CARDS = 'board_cards';
/** The most open cards she is shown in one reply. The rest are counted, and she can ask for a list. */
export const CARDS_IN_REPLY = 40;
/** The most cards one call to the listing tool returns. */
export const CARDS_IN_LISTING = 80;
/** What a board starts with when none are named. The last one holds what is finished. */
export const STARTER_LISTS = ['To do', 'Doing', 'Done'] as const;
export const STARTER_BOARD = 'My board';
/** The name her own board goes by among the connected sources. */
export const BOARD_SOURCE = 'Your board';

export const AddCard = z.object({
  title: z.string().trim().min(1).max(BOARD_LIMITS.title),
  board: Name.optional(),
  list: Name.optional(),
  notes: z.string().trim().max(BOARD_LIMITS.notes).optional(),
  due: When.optional(),
  checklist: Steps.optional(),
  private: z.boolean().optional(),
});
export type AddCard = z.infer<typeof AddCard>;

export const UpdateCard = z
  .object({
    card: z.string().trim().min(1).max(60),
    title: z.string().trim().min(1).max(BOARD_LIMITS.title).optional(),
    notes: z.string().trim().max(BOARD_LIMITS.notes).optional(),
    due: WhenOrNone.optional(),
    list: Name.optional(),
    board: Name.optional(),
    done: z.literal(true).optional(),
    archive: z.literal(true).optional(),
    restore: z.literal(true).optional(),
    add_steps: Steps.optional(),
    check: Steps.optional(),
    uncheck: Steps.optional(),
  })
  .refine((u) => [u.done, u.archive, u.restore].filter(Boolean).length <= 1, { message: 'Choose one of done, archive and restore.' })
  .refine((u) => !(u.done && u.list), { message: 'Give "done" or a list to move to, not both.' })
  .refine((u) => Object.keys(u).length > 1, { message: 'Say what to change.' });
export type UpdateCard = z.infer<typeof UpdateCard>;

export const ListCards = z.object({ board: Name.optional(), list: Name.optional(), archived: z.boolean().optional() });
export type ListCards = z.infer<typeof ListCards>;

/** Where a card is, as every connected card says it: "Board › List". */
export const cardPlace = (board: string, list: string) => `${board} › ${list}`;

/** The short name she uses for a card: the start of its id. */
export const cardRef = (id: string) => id.slice(0, 8);

/** The stored checklist, read back. Anything that is not a list of steps reads as none. */
export function readChecklist(stored: string): CheckItem[] {
  try {
    const parsed: unknown = JSON.parse(stored || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((p) => (p && typeof p === 'object' && typeof (p as CheckItem).text === 'string' ? [{ text: (p as CheckItem).text, done: Boolean((p as CheckItem).done) }] : [])).slice(0, BOARD_LIMITS.checklist);
  } catch {
    return [];
  }
}

/** A card's notes and steps as one text, for finding it by word and for reading it in a reply. */
export function cardText(notes: string, checklist: CheckItem[]): string {
  const steps = checklist.length ? `Steps:\n${checklist.map((s) => `- [${s.done ? 'x' : ' '}] ${s.text}`).join('\n')}` : '';
  return [notes.trim(), steps].filter(Boolean).join('\n\n');
}

const plain = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The one name meant by what was said: the same words whatever the case, or else the only name that starts with
 * or contains them. A string back is what went wrong, in words she can act on.
 */
export function pickNamed<T extends { name: string }>(all: T[], said: string, what: 'board' | 'list'): T | string {
  const want = plain(said);
  const names = all.map((a) => `"${a.name}"`).join(', ');
  const exact = all.filter((a) => plain(a.name) === want);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return `More than one ${what} is called "${said}". Ask them which they mean.`;
  const starts = all.filter((a) => plain(a.name).startsWith(want));
  if (starts.length === 1) return starts[0]!;
  const holds = all.filter((a) => plain(a.name).includes(want));
  if (holds.length === 1) return holds[0]!;
  if (starts.length + holds.length === 0) return all.length ? `There is no ${what} called "${said}". The ${what}s are: ${names}.` : `There is no ${what} yet.`;
  return `"${said}" fits more than one ${what}: ${(starts.length > 1 ? starts : holds).map((a) => `"${a.name}"`).join(', ')}. Use the whole name.`;
}

/** The ids in their new order once `id` sits at `to` (or at the bottom when `to` is left out or past the end). */
export function reorder(ids: string[], id: string, to?: number): string[] {
  const rest = ids.filter((i) => i !== id);
  const at = to === undefined ? rest.length : Math.max(0, Math.min(to, rest.length));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** Ticks or unticks the steps named, each matched as a name is. What could not be matched comes back too. */
export function tickSteps(checklist: CheckItem[], said: string[], done: boolean): { checklist: CheckItem[]; missing: string[] } {
  const next = checklist.map((s) => ({ ...s }));
  const missing: string[] = [];
  for (const one of said) {
    const hit = pickNamed(next.map((s, i) => ({ name: s.text, i })), one, 'list');
    if (typeof hit === 'string') missing.push(one);
    else next[hit.i]!.done = done;
  }
  return { checklist: next, missing };
}

export interface CardLine {
  id: string;
  title: string;
  board: string;
  list: string;
  /** The list holds what is finished. */
  finished: boolean;
  dueAt: Date | null;
  allDay: boolean;
  checklist: CheckItem[];
  archived?: boolean;
}

/** One card as she reads it: `[ref] title (Board › List; due …; 2 of 4 steps done)`. */
export function cardLine(c: CardLine, now: Date, zone: string): string {
  const notes = [cardPlace(c.board, c.list)];
  if (c.archived) notes.push('put away');
  if (c.dueAt) {
    const due = wallTime(c.dueAt, zone);
    const late = !c.finished && !c.archived && (c.allDay ? due.slice(0, 10) < wallTime(now, zone).slice(0, 10) : c.dueAt.getTime() < now.getTime());
    notes.push(`${late ? 'OVERDUE, was due' : 'due'} ${c.allDay ? due.slice(0, 10) : due.replace('T', ' ')}`);
  }
  if (c.checklist.length) notes.push(`${c.checklist.filter((s) => s.done).length} of ${c.checklist.length} steps done`);
  return `- [${cardRef(c.id)}] ${c.title} (${notes.join('; ')})`;
}

/** Open cards for a reply: overdue and soonest first, then the rest in the order given. */
export function orderCards<T extends { dueAt: Date | null }>(cards: T[]): T[] {
  return [...cards].sort((a, b) => (a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) - (b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY));
}

export interface BoardShape {
  name: string;
  lists: { name: string; done: boolean; count: number }[];
}

/**
 * What she is told about the owner's own board. `canChange` is false in a reply that reads the web or that nobody
 * is present for: she can see the board there and say what is on it, and nothing more.
 */
export function boardBlock(input: { boards: BoardShape[]; cards: CardLine[]; more: number; withheldPrivate: number; canChange: boolean; trello: boolean; now: Date; zone: string }): string {
  const shape = input.boards.length
    ? `Their boards and lists, left to right:\n${input.boards.map((b) => `- ${b.name}: ${b.lists.map((l) => `${l.name} (${l.count}${l.done ? ', finished' : ''})`).join(' · ') || 'no lists'}`).join('\n')}`
    : 'They have no board yet.';
  const lines = input.cards.map((c) => cardLine(c, input.now, input.zone));
  const open = lines.length
    ? `\n\nCards not yet finished, soonest first (times are theirs, ${input.zone}):\n${lines.join('\n')}${input.more ? `\n…and ${input.more} more not shown.${input.canChange ? ` Call ${LIST_CARDS} to read a whole list.` : ''}` : ''}`
    : input.boards.length ? '\n\nNo card is waiting on any list.' : '';
  const held = input.withheldPrivate ? `\n${input.withheldPrivate} private card${input.withheldPrivate === 1 ? ' is' : 's are'} on the board and not shown to you here; say so if they ask what is on it.` : '';
  const how = input.canChange
    ? `They keep a board in this app: boards, each with lists, each holding cards. It is theirs and yours to keep: changing it changes nothing outside, so do it at once and without a card to confirm.
- When they ask for a card, or for something to go on the board, call ${ADD_CARD}. Leave "list" out for the first list of the board. With more than one board and none named, pick the one the card plainly belongs to, or ask.${input.boards.length ? '' : ` They have no board yet: ${ADD_CARD} makes a first one called "${STARTER_BOARD}" with ${STARTER_LISTS.join(', ')}.`}
- When they say a card has moved on, is finished, should be put away, or should change, call ${UPDATE_CARD} with the card's code in square brackets. Never show them the code. "done" moves it to the board's finished list.
- To see every card on a list, or the cards put away, call ${LIST_CARDS}.
- You cannot delete a card, a list or a board, or make a list: putting a card away is as far as you go. They do the rest under Board.
- After a tool answers, tell them in a line what you did, naming the list. If you got it wrong they can say so and you fix it.
- Only add what they asked for. A task with a time to be reminded of belongs on the task list; work that moves through stages belongs on the board. When it is unclear which they mean, ask.${input.trello ? '\n- This is not Trello. A card on a Trello board still needs their confirmation; use Trello only when they name it or name one of its boards.' : ''}`
    : 'You can read their own board here but not change it. If they ask you to add or move a card, say you can do that in an ordinary reply.';
  return `${how}\n\n${shape}${open}${held}`;
}

export const addCardTool: ClientTool = {
  name: ADD_CARD,
  description: 'Adds a card to the owner\'s own board in this app, at once. Not for Trello.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: `What the card is, in a few words. At most ${BOARD_LIMITS.title} characters.` },
      board: { type: 'string', description: 'The board\'s name. Leave out when they have one board.' },
      list: { type: 'string', description: 'The list\'s name. Left out: the first list of the board.' },
      notes: { type: 'string', description: 'Anything more they said about it.' },
      due: { type: 'string', description: 'When it is due, in their time: "YYYY-MM-DDTHH:MM", or "YYYY-MM-DD" for a day with no time. Leave out if they gave no date.' },
      checklist: { type: 'array', items: { type: 'string' }, description: 'Steps to tick off, in order, if they gave any.' },
      private: { type: 'boolean', description: 'True for something sensitive: health, money, family or legal matters.' },
    },
    required: ['title'],
  },
};

export const updateCardTool: ClientTool = {
  name: UPDATE_CARD,
  description: 'Changes one card on the owner\'s own board, at once: moves it, marks it done, puts it away, brings it back, rewords it, sets its date or ticks its steps.',
  inputSchema: {
    type: 'object',
    properties: {
      card: { type: 'string', description: 'The card\'s code, the letters and digits in square brackets.' },
      list: { type: 'string', description: 'Move it to this list.' },
      board: { type: 'string', description: 'The board that list is on, when it is not the card\'s own.' },
      done: { type: 'boolean', description: 'True: it is finished. It moves to its board\'s finished list.' },
      archive: { type: 'boolean', description: 'True: put it away. It leaves the board and can be brought back.' },
      restore: { type: 'boolean', description: 'True: bring back a card that was put away.' },
      title: { type: 'string', description: 'New wording.' },
      notes: { type: 'string', description: 'New notes, replacing the old.' },
      due: { type: 'string', description: 'New due time, "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" in their time, or "none" to take the date off.' },
      add_steps: { type: 'array', items: { type: 'string' }, description: 'Steps to add to the end of its checklist.' },
      check: { type: 'array', items: { type: 'string' }, description: 'Steps to tick, by their wording.' },
      uncheck: { type: 'array', items: { type: 'string' }, description: 'Steps to untick, by their wording.' },
    },
    required: ['card'],
  },
};

export const listCardsTool: ClientTool = {
  name: LIST_CARDS,
  description: 'Reads the cards on the owner\'s own board with their codes: one list, one board, or everything not finished. Also the cards put away.',
  inputSchema: {
    type: 'object',
    properties: {
      board: { type: 'string', description: 'Only this board.' },
      list: { type: 'string', description: 'Only this list.' },
      archived: { type: 'boolean', description: 'True: the cards put away instead of the ones on the board.' },
    },
  },
};

// ----- copying a board in from Trello -----

export interface BoardCopy {
  lists: { name: string; done: boolean; cards: { title: string; notes: string; checklist: CheckItem[]; dueAt: Date | null }[] }[];
  /** What did not fit, in words for the owner. Empty when everything came across. */
  left: string[];
}

/**
 * A Trello board cut to what a board here holds: its lists in order, its cards in order with their labels written
 * under the notes, and every checklist on a card joined into one. A list called "Done" holds what is finished.
 */
export function fromTrello(whole: { lists: { id: string; name: string }[]; cards: { listId: string; title: string; notes: string; labels: string[]; dueAt: Date | null; checklist: CheckItem[] }[] }): BoardCopy {
  const left: string[] = [];
  const kept = whole.lists.slice(0, BOARD_LIMITS.lists);
  if (whole.lists.length > kept.length) left.push(`${whole.lists.length - kept.length} list${whole.lists.length - kept.length === 1 ? '' : 's'} past the first ${BOARD_LIMITS.lists}`);
  const ids = new Set(kept.map((l) => l.id));
  const onKept = whole.cards.filter((c) => ids.has(c.listId));
  const cards = onKept.slice(0, BOARD_LIMITS.cards);
  if (onKept.length > cards.length) left.push(`${onKept.length - cards.length} card${onKept.length - cards.length === 1 ? '' : 's'} past the first ${BOARD_LIMITS.cards}`);
  let cutNotes = 0;
  let cutSteps = 0;
  const lists = kept.map((l) => ({
    name: l.name.trim().slice(0, BOARD_LIMITS.name) || 'List',
    done: plain(l.name) === 'done',
    cards: cards
      .filter((c) => c.listId === l.id)
      .map((c) => {
        const notes = [c.notes.trim(), c.labels.length ? `Labels: ${c.labels.join(', ')}` : ''].filter(Boolean).join('\n\n');
        if (notes.length > BOARD_LIMITS.notes) cutNotes += 1;
        if (c.checklist.length > BOARD_LIMITS.checklist) cutSteps += 1;
        return {
          title: c.title.trim().slice(0, BOARD_LIMITS.title) || '(untitled)',
          notes: notes.slice(0, BOARD_LIMITS.notes),
          checklist: c.checklist.slice(0, BOARD_LIMITS.checklist).map((i) => ({ text: i.text.trim().slice(0, BOARD_LIMITS.checkItem), done: i.done })).filter((i) => i.text),
          dueAt: c.dueAt,
        };
      }),
  }));
  if (cutNotes) left.push(`the end of the notes on ${cutNotes} card${cutNotes === 1 ? '' : 's'}`);
  if (cutSteps) left.push(`steps past the first ${BOARD_LIMITS.checklist} on ${cutSteps} card${cutSteps === 1 ? '' : 's'}`);
  return { lists, left };
}
