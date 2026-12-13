import { ERRAND_OFFER_TEXT, ERRAND_STARTED_TEXT, type Errand } from '@ai-assist/core';
import type { errands } from './db/schema.ts';
import { env } from './env.ts';

// Errands: work she does in the background over many steps while the owner does something else.
//
// An errand runs unattended, so it keeps the rules a scheduled reply keeps and adds none of its own: it either
// reads the web and sees nothing private, or works with the owner's own things and stays off the web; private
// memories are held back either way; and it changes nothing. A change it thinks is needed arrives as the usual
// card on its result, which does nothing until the owner confirms it.

export type ErrandRow = typeof errands.$inferSelect;

export const OFFER_TEXT = ERRAND_OFFER_TEXT;
export const STARTED_TEXT = ERRAND_STARTED_TEXT;

export const RESTART_PROBLEM = 'The server restarted while I was working on this, so it was not finished. Ask me again to start over.';
export const outOfTime = (minutes: number) => `I ran out of time (${minutes} ${minutes === 1 ? 'minute' : 'minutes'}) before I finished. Ask me again, perhaps for a smaller piece of it.`;

/** The notification's title. Apple and the push relays can read it, so it never says what the errand was about. */
export const DONE_TITLE = 'I finished what you asked me to look into.';
export const FAILED_TITLE = 'I could not finish what you asked me to look into.';

export const toErrand = (e: ErrandRow): Errand => ({
  id: e.id,
  conversationId: e.conversationId,
  messageId: e.messageId,
  status: e.status,
  web: e.web,
  steps: e.steps,
  problem: e.problem,
  resultMessageId: e.resultMessageId,
  startedAt: e.startedAt?.toISOString() ?? null,
  finishedAt: e.finishedAt?.toISOString() ?? null,
  maxMinutes: env.errandMaxMinutes,
  routineId: e.routineId,
});

/** What she is told when a reply is an errand. */
export function errandBlock(input: { web: boolean; maxMinutes: number }): string {
  return [
    `An errand: they asked you to work on their last message in the background and are not here. You have about ${input.maxMinutes} minutes and many more lookups than in an ordinary reply, so take the steps the job needs before you write.`,
    input.web
      ? 'This errand reads the web, so nothing private and none of their connected tools are in front of you.'
      : 'This errand works with their own things: what you remember, their connected sources and any tools they switched on. It does not use the web.',
    'You cannot ask them anything while you work. Where something is unclear, choose the most likely meaning and say what you assumed.',
    'What you write is the finished result, read later and on its own: lead with the answer or the recommendation, then what it rests on, then what you could not find out. Do not describe your process step by step, and do not say you will get back to them.',
    'You change nothing during an errand. If the result calls for a change, propose it in the usual way and it will wait for them to confirm.',
  ].join(' ');
}

/** One thing she did, in a few words for the owner to watch. Addresses are cut to the site; a search keeps its words. */
export function stepText(event: { type: 'web'; kind: 'search' | 'fetch'; text: string } | { type: 'tool'; server: string; tool: string; asks: boolean }): string {
  if (event.type === 'tool') return event.server === 'skill' ? `Opened the skill ${event.tool}` : event.server === 'tasks' ? 'Looked at your task list' : `${event.asks ? 'Wants to use' : 'Used'} ${event.server} · ${event.tool}`;
  if (event.kind === 'search') return `Searched: ${event.text.replace(/\s+/g, ' ').slice(0, 120)}`;
  try {
    return `Read a page on ${new URL(event.text).hostname.replace(/^www\./, '')}`;
  } catch {
    return 'Read a page';
  }
}
