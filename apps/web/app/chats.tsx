'use client';

import type { Conversation } from '@ai-assist/core';
import { Icon } from './icons';

/** What the main pane is showing: the whole day, one conversation, or a new one not yet started. */
export type Chat = { kind: 'today' } | { kind: 'chat'; key: string; id: string | null; title: string };

const DAY = 86_400_000;
/** Which heading a conversation sits under, by when it was last used. */
function bucket(updatedAt: string, now: Date): string {
  const d = new Date(updatedAt);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= startOfToday) return 'Today';
  if (d.getTime() >= startOfToday - DAY) return 'Yesterday';
  if (d.getTime() >= startOfToday - 6 * DAY) return 'This week';
  if (d.getTime() >= startOfToday - 29 * DAY) return 'This month';
  return 'Older';
}

/** The conversations in the side menu: start a new one, go back to an old one, or return to the day as a whole. */
export function Chats({
  list,
  current,
  locked,
  onToday,
  onNew,
  onPick,
}: {
  list: Conversation[];
  /** What the Stream is showing, or null while another lens is open. */
  current: Chat | null;
  /** True while a reply is being written: switching away would cut it off. */
  locked: boolean;
  onToday: () => void;
  onNew: () => void;
  onPick: (c: Conversation) => void;
}) {
  const now = new Date();
  const groups: { title: string; items: Conversation[] }[] = [];
  for (const c of list) {
    const title = bucket(c.updatedAt, now);
    const last = groups[groups.length - 1];
    if (last?.title === title) last.items.push(c);
    else groups.push({ title, items: [c] });
  }
  const currentId = current?.kind === 'chat' ? current.id : null;

  return (
    <section className="chats" aria-label="Conversations">
      <div className="chats-top">
        <h2>Conversations</h2>
        <button className="icon-btn" onClick={onNew} disabled={locked} aria-label="New conversation" title={locked ? 'Wait for the reply to finish' : 'Start a new conversation'}>
          <Icon name="plus" />
        </button>
      </div>
      <button className={`chats-row today${current?.kind === 'today' ? ' on' : ''}`} onClick={onToday} disabled={locked} aria-current={current?.kind === 'today' ? 'page' : undefined}>
        <b>Today</b>
        <span>Everything, in order</span>
      </button>
      <div className="chats-list">
        {current?.kind === 'chat' && current.id === null && (
          <div className="chats-row on" aria-current="page">
            New chat
          </div>
        )}
        {list.length === 0 && <p className="hint pad">No conversations yet. Start one with +, or just talk into Today.</p>}
        {groups.map((g) => (
          <div key={g.title}>
            <h3>{g.title}</h3>
            {g.items.map((c) => (
              <button key={c.id} className={`chats-row${c.id === currentId ? ' on' : ''}`} onClick={() => onPick(c)} disabled={locked && c.id !== currentId} aria-current={c.id === currentId ? 'page' : undefined} title={c.title}>
                {c.title}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
