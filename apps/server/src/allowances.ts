import { ALLOWANCE_LIMITS, type Allowance } from '@ai-assist/core';
import type { ActionKind, ActionPayload, CardChangePayload, EmailChangePayload, ToolPayload } from './actions.ts';
import type { allowances } from './db/schema.ts';

// Standing permissions, with no database in them: what one may cover, and when one has lapsed.
// One is only ever made from a card the owner confirmed, and covers the narrowest thing that card names.

export interface Standing {
  /** What is covered, as a key. */
  scope: string;
  /** The same in words, shown on the button and in the list. */
  label: string;
}

/**
 * What a standing permission for this action would cover, or null when it must always be asked.
 * Always asked: anything that cannot be taken back or is hard to notice (sending mail, Trash, archiving a card,
 * a tool that destroys something), saving a skill (it changes how she behaves), and a card that would make a new list.
 */
export function standingFor(kind: ActionKind, payload: ActionPayload, target: string, targetId: string | null, tool?: { destructive: boolean }): Standing | null {
  switch (kind) {
    case 'create_card':
      // Only a list that exists: one list, by its id, so renaming it does not widen or lose the permission.
      return targetId && !targetId.startsWith('new:') ? { scope: `list:${targetId}`, label: `Add cards to ${target}` } : null;
    case 'create_event':
      return { scope: 'calendar', label: 'Add events to your Google Calendar' };
    case 'update_event':
      return { scope: 'calendar', label: 'Change events on your Google Calendar' };
    case 'draft_email':
      return { scope: 'drafts', label: 'Save drafts in Gmail' };
    case 'update_card':
      return (payload as CardChangePayload).archive ? null : { scope: 'cards', label: 'Change Trello cards (not archive them)' };
    case 'update_email':
      return (payload as EmailChangePayload).trash ? null : { scope: 'mail', label: 'Mark, star and archive mail (not Trash)' };
    case 'use_tool': {
      const p = payload as ToolPayload;
      return tool && !tool.destructive ? { scope: `tool:${p.server}__${p.tool}`, label: `Use ${p.tool} on ${p.server}` } : null;
    }
    default:
      return null;
  }
}

const DAY = 86_400_000;
type Row = Pick<typeof allowances.$inferSelect, 'lastUsedAt' | 'createdAt'>;
/** When it lapses: so long after it was last used, or made. */
export const lapsesAt = (a: Row): Date => new Date((a.lastUsedAt ?? a.createdAt).getTime() + ALLOWANCE_LIMITS.idleDays * DAY);
export const isLapsed = (a: Row, now = new Date()): boolean => lapsesAt(a).getTime() <= now.getTime();

export const toAllowance = (a: typeof allowances.$inferSelect): Allowance => ({
  id: a.id,
  kind: a.kind,
  label: a.label,
  uses: a.uses,
  lastUsedAt: a.lastUsedAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  lapsesAt: lapsesAt(a).toISOString(),
});
