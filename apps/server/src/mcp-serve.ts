import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { cardLine, cardText, orderCards, pickNamed, type CardLine } from './board.ts';
import type { CheckItem } from '@ai-assist/core';
import { relevance, tokens } from './memory.ts';
import { orderTasks, taskLine, type TaskLine } from './tasks.ts';

// The other side of mcp.ts: here this server is the one that offers tools, so that another assistant the owner runs
// (Hermes, say) can look things up. Everything offered only reads. Nothing marked private is ever returned, whatever
// is asked: an outside assistant is not the owner, and there is nobody present to allow it. What is held back is
// counted, so the other assistant does not take a short list for the whole of it.
// A caller proves itself with an access token (the access-token command makes one). The endpoint is POST /serve/mcp (/mcp itself is the owner's Connections page).

/** How every access token starts, so one is recognisable in a config file and cannot be mistaken for a session. */
export const TOKEN_PREFIX = 'nfro_';
/** The most of anything one answer holds. */
export const TASKS_SERVED = 100;
export const CARDS_SERVED = 100;
export const MEMORIES_SERVED = 30;
export const NAME_MAX = 60;

export const newAccessToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url');

/** The token in an Authorization header, or null when there is none of the right shape. Nothing else is accepted: not a cookie, not a session. */
export function bearerAccessToken(header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return /^nfro_[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/** A name for a token as the owner typed it, checked. Returns what is wrong, or null. */
export function tokenNameProblem(name: string): string | null {
  if (!name.trim()) return 'Give it a name: the assistant it is for.';
  if (name.length > NAME_MAX) return `That name is longer than ${NAME_MAX} characters.`;
  if (/[\u0000-\u001f]/.test(name)) return 'That name has a character that cannot be shown.';
  return null;
}

type Sensitive = { sensitivity: 'normal' | 'private' };
const split = <T extends Sensitive>(rows: T[]) => ({ shown: rows.filter((r) => r.sensitivity === 'normal'), held: rows.filter((r) => r.sensitivity === 'private').length });
const heldLine = (held: number, what: string) => (held ? `\n\n${held} more ${what}${held === 1 ? ' is' : ' are'} marked private and not shown here.` : '');

export type ServedTask = TaskLine & Sensitive;
export function tasksText(rows: ServedTask[], now: Date, zone: string): string {
  const { shown, held } = split(rows);
  const ordered = orderTasks(shown);
  const lines = ordered.slice(0, TASKS_SERVED).map((t) => taskLine(t, now, zone));
  const more = ordered.length - lines.length;
  const body = lines.length ? `Open tasks (times are ${zone}):\n${lines.join('\n')}${more > 0 ? `\n…and ${more} more.` : ''}` : 'There are no open tasks to show.';
  return body + heldLine(held, held === 1 ? 'task' : 'tasks');
}

export type ServedCard = CardLine & Sensitive & { notes: string };
export interface ServedBoard {
  name: string;
  lists: { name: string; done: boolean }[];
}
export function boardText(input: { boards: ServedBoard[]; cards: ServedCard[]; board?: string; list?: string; now: Date; zone: string }): string {
  if (!input.boards.length) return 'There is no board yet.';
  let cards = input.cards;
  if (input.board) {
    const hit = pickNamed(input.boards, input.board, 'board');
    if (typeof hit === 'string') return hit;
    cards = cards.filter((c) => c.board === hit.name);
    if (input.list) {
      const list = pickNamed(hit.lists, input.list, 'list');
      if (typeof list === 'string') return list;
      cards = cards.filter((c) => c.list === list.name);
    }
  } else if (input.list) {
    const wanted = input.list.trim().toLowerCase();
    cards = cards.filter((c) => c.list.toLowerCase() === wanted);
  }
  const { shown, held } = split(cards);
  const ordered = orderCards(shown);
  const lines = ordered.slice(0, CARDS_SERVED).map((c) => cardLine(c, input.now, input.zone));
  const more = ordered.length - lines.length;
  // Counts would give away how many private cards a list holds, so the shape names the lists and nothing more.
  const shape = input.boards.map((b) => `- ${b.name}: ${b.lists.map((l) => l.name + (l.done ? ' (finished)' : '')).join(', ') || 'no lists'}`).join('\n');
  const body = lines.length ? `Cards (times are ${input.zone}):\n${lines.join('\n')}${more > 0 ? `\n…and ${more} more. Ask for one board or list to see the rest.` : ''}` : 'There are no cards to show.';
  return `Boards and their lists:\n${shape}\n\n${body}${heldLine(held, held === 1 ? 'card' : 'cards')}`;
}

/** One card in full, by the code from the listing. A private card answers exactly as one that does not exist. */
export function cardDetail(cards: ServedCard[], code: string, now: Date, zone: string): string {
  const ref = code.replace(/[[\]\s]/g, '').toLowerCase();
  const none = `There is no card with the code "${code.slice(0, 40)}". Use a code from the board listing.`;
  if (ref.length < 6) return none;
  const hits = cards.filter((c) => c.sensitivity === 'normal' && (c.id === ref || c.id.startsWith(ref)));
  if (hits.length > 1) return 'That code fits more than one card. Use the whole code from the listing.';
  const card = hits[0];
  if (!card) return none;
  const text = cardText(card.notes, card.checklist as CheckItem[]);
  return `${cardLine(card, now, zone).slice(2)}${text ? `\n\n${text}` : '\n\nIt has no notes and no steps.'}`;
}

export interface ServedMemory extends Sensitive {
  id: string;
  text: string;
  subject: string;
  updatedAt: Date;
}
export function memoriesText(rows: ServedMemory[], query: string | undefined): string {
  const normal = rows.filter((r) => r.sensitivity === 'normal');
  const asked = query?.trim();
  let picked = normal;
  if (asked) {
    const words = tokens(asked);
    picked = normal
      .map((fact) => ({ fact, score: relevance(words, fact) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score || b.fact.updatedAt.getTime() - a.fact.updatedAt.getTime())
      .map((s) => s.fact);
  } else picked = [...normal].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const lines = picked.slice(0, MEMORIES_SERVED).map((f) => `- ${f.subject}: ${f.text}`);
  const more = picked.length - lines.length;
  // Private memories are not counted against a search: a count that changes with the words asked would let a caller
  // find out what they are about. Without a search the count is of all of them and says nothing of their subject.
  const held = asked ? 0 : rows.length - normal.length;
  if (!lines.length) return (asked ? `Nothing remembered matches "${asked.slice(0, 80)}". Private memories are never searched from here.` : 'Nothing is remembered yet.') + heldLine(held, held === 1 ? 'memory' : 'memories');
  return `${asked ? `Memories matching "${asked.slice(0, 80)}"` : 'Most recent memories'}:\n${lines.join('\n')}${more > 0 ? `\n…and ${more} more. Search with other words to find them.` : ''}${heldLine(held, held === 1 ? 'memory' : 'memories')}`;
}

export interface ServedRoutine {
  text: string;
  cadence: 'daily' | 'weekdays' | 'weekly';
  weekday: number | null;
  at: string;
  enabled: boolean;
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function routinesText(rows: ServedRoutine[], zone: string): string {
  if (!rows.length) return 'There are no routines.';
  const when = (r: ServedRoutine) => (r.cadence === 'daily' ? 'every day' : r.cadence === 'weekdays' ? 'on weekdays' : `every ${DAYS[r.weekday ?? 1] ?? 'week'}`);
  return `Routines (times are ${zone}):\n${rows.map((r) => `- ${when(r)} at ${r.at}${r.enabled ? '' : ' (switched off)'}: ${r.text}`).join('\n')}`;
}

/** Where the answers come from. The routes give the real one, bound to the token's owner; tests give their own. */
export interface Reader {
  zone: string;
  tasks(): Promise<ServedTask[]>;
  board(): Promise<{ boards: ServedBoard[]; cards: ServedCard[] }>;
  memories(): Promise<ServedMemory[]>;
  routines(): Promise<ServedRoutine[]>;
}

export const SERVED_TOOLS = ['tasks', 'board', 'card', 'memories', 'routines'] as const;

/** A fresh server for one request. Every tool is marked read-only, and is. */
export function createServed(reader: Reader, opts: { ownerName: string; onCall?: (tool: string) => void; now?: () => Date }): McpServer {
  const server = new McpServer(
    { name: 'nefertiti', version: '1.0.0' },
    { instructions: `Read-only access to ${opts.ownerName}'s assistant, Nefertiti: their tasks, board, routines and what she remembers about them. Nothing can be changed from here, and anything marked private is left out.` },
  );
  const now = () => opts.now?.() ?? new Date();
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const say = (tool: string, text: string) => {
    opts.onCall?.(tool);
    return { content: [{ type: 'text' as const, text }] };
  };

  server.registerTool('tasks', { title: 'Open tasks', description: "The owner's open tasks, overdue and soonest first, with due times and reminders.", inputSchema: {}, annotations: readOnly }, async () => say('tasks', tasksText(await reader.tasks(), now(), reader.zone)));
  server.registerTool(
    'board',
    { title: 'Board', description: "The owner's boards, their lists, and the cards on them that are not put away. Each card has a code in square brackets for the card tool.", inputSchema: { board: z.string().max(80).optional().describe('Only this board, by name.'), list: z.string().max(80).optional().describe('Only this list, by name.') }, annotations: readOnly },
    async ({ board, list }) => say('board', boardText({ ...(await reader.board()), board, list, now: now(), zone: reader.zone })),
  );
  server.registerTool(
    'card',
    { title: 'One card', description: 'One card in full: its notes and its steps. Give the code from the board listing.', inputSchema: { code: z.string().min(1).max(40).describe('The code in square brackets from the board listing.') }, annotations: readOnly },
    async ({ code }) => say('card', cardDetail((await reader.board()).cards, code, now(), reader.zone)),
  );
  server.registerTool(
    'memories',
    { title: 'Memories', description: 'What Nefertiti remembers about the owner and the people and things in their life. Give words to search by; without any, the most recent are returned.', inputSchema: { query: z.string().max(200).optional().describe('Words to look for.') }, annotations: readOnly },
    async ({ query }) => say('memories', memoriesText(await reader.memories(), query)),
  );
  server.registerTool('routines', { title: 'Routines', description: 'The things Nefertiti does for the owner on a schedule, and when.', inputSchema: {}, annotations: readOnly }, async () => say('routines', routinesText(await reader.routines(), reader.zone)));
  return server;
}
