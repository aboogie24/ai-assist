'use client';

import type { ChatInput, MemoryChange, TaskClass, User } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, errorText } from './api';

interface Item {
  key: string;
  /** Server id, once known. */
  id: string | null;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  taskClass: TaskClass | null;
  withheldPrivate: number;
  notice: string | null;
  changes: MemoryChange[];
  /** Ids of changes the owner has undone from the chip. */
  undone: string[];
  pending: boolean;
  error: string | null;
}

const blank = (role: Item['role'], content = ''): Item => ({
  key: crypto.randomUUID(),
  id: null,
  role,
  content,
  model: null,
  taskClass: null,
  withheldPrivate: 0,
  notice: null,
  changes: [],
  undone: [],
  pending: role === 'assistant',
  error: null,
});

const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d.*$/, '');
const CLASSES: { value: NonNullable<ChatInput['taskClass']>; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'quick', label: 'Quick' },
  { value: 'general', label: 'General' },
  { value: 'deep', label: 'Think hard' },
];

export function Chat({ user, onMemoryChanged }: { user: User; onMemoryChanged: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [taskClass, setTaskClass] = useState<NonNullable<ChatInput['taskClass']>>('auto');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [topError, setTopError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const convRef = useRef<string | null>(null);

  // Pick up the most recent conversation.
  useEffect(() => {
    (async () => {
      try {
        const [latest] = await api.conversations();
        if (latest) {
          const messages = await api.messages(latest.id);
          convRef.current = latest.id;
          setConversationId(latest.id);
          setItems(messages.map((m) => ({ ...blank(m.role, m.content), id: m.id, model: m.model, taskClass: m.taskClass, withheldPrivate: m.withheldPrivate, pending: false })));
        }
      } catch (err) {
        setTopError(errorText(err));
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [items]);

  const patch = useCallback((key: string, change: (item: Item) => Item) => {
    setItems((all) => all.map((it) => (it.key === key ? change(it) : it)));
  }, []);

  const run = useCallback(
    async (input: ChatInput, replyKey: string, userKey: string | null) => {
      setBusy(true);
      setTopError(null);
      try {
        await api.chat(input, (event) => {
          if (event.type === 'meta') {
            convRef.current = event.conversationId;
            setConversationId(event.conversationId);
            if (userKey && event.userMessageId) patch(userKey, (it) => ({ ...it, id: event.userMessageId }));
            patch(replyKey, (it) => ({ ...it, model: event.model, taskClass: event.taskClass, withheldPrivate: event.withheldPrivate, notice: event.notice }));
          } else if (event.type === 'delta') {
            patch(replyKey, (it) => ({ ...it, content: it.content + event.text }));
          } else if (event.type === 'done') {
            patch(replyKey, (it) => ({ ...it, id: event.message.id, content: event.message.content, model: event.message.model, pending: false }));
          } else if (event.type === 'memory') {
            patch(replyKey, (it) => ({ ...it, changes: event.changes }));
            onMemoryChanged();
          } else if (event.type === 'error') {
            patch(replyKey, (it) => ({ ...it, pending: false, error: event.message }));
          }
        });
      } catch (err) {
        patch(replyKey, (it) => ({ ...it, pending: false, error: errorText(err) }));
      } finally {
        patch(replyKey, (it) => (it.pending ? { ...it, pending: false, error: it.error ?? (it.content ? null : 'The reply was cut off.') } : it));
        setBusy(false);
      }
    },
    [onMemoryChanged, patch],
  );

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    const mine = blank('user', text);
    const reply = blank('assistant');
    setItems((all) => [...all, mine, reply]);
    setDraft('');
    void run({ conversationId: convRef.current ?? undefined, text, taskClass }, reply.key, mine.key);
  }

  function allowPrivate(item: Item) {
    if (!item.id || busy) return;
    const reply = blank('assistant');
    setItems((all) => all.map((it) => (it.key === item.key ? reply : it)));
    void run({ retryOf: item.id, allowPrivate: true, taskClass }, reply.key, null);
  }

  async function undo(item: Item, change: MemoryChange) {
    try {
      if (change.action === 'add') await api.deleteFact(change.fact.id);
      else if (change.action === 'forget') await api.restoreFact(change.fact.id);
      else {
        const previous = change.fact.history.find((h) => h.previousText)?.previousText;
        if (previous) await api.updateFact(change.fact.id, { text: previous });
      }
      patch(item.key, (it) => ({ ...it, undone: [...it.undone, change.fact.id] }));
      onMemoryChanged();
    } catch (err) {
      setTopError(errorText(err));
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function newConversation() {
    convRef.current = null;
    setConversationId(null);
    setItems([]);
  }

  const lastKey = items[items.length - 1]?.key;
  const verb = { add: 'Remembered', update: 'Updated', forget: 'Forgot' } as const;

  return (
    <section className="chat">
      <div className="thread" aria-live="polite">
        {loaded && items.length === 0 && (
          <div className="empty">
            <h1>What&apos;s on your mind, {user.name}?</h1>
            <p className="lede">Tell me about your day, your work, the people in it. I keep what matters and you can see all of it under Me.</p>
          </div>
        )}
        {items.map((item) => (
          <div key={item.key} className={`msg ${item.role}`}>
            <div className="bubble">
              {item.content || (item.pending ? <span className="typing">…</span> : null)}
              {item.error && <p className="error" role="alert">{item.error}</p>}
            </div>
            {item.role === 'assistant' && (item.model || item.notice) && (
              <div className="meta">
                {item.model && (
                  <span>
                    {shortModel(item.model)}
                    {item.taskClass ? ` · ${item.taskClass}` : ''}
                  </span>
                )}
                {item.notice && <span> · {item.notice}</span>}
              </div>
            )}
            {item.role === 'assistant' && item.withheldPrivate > 0 && !item.pending && (
              <div className="gate">
                <span>
                  I held back {item.withheldPrivate} private {item.withheldPrivate === 1 ? 'memory' : 'memories'} for this answer.
                </span>
                {item.key === lastKey && item.id && (
                  <button className="chip gold" disabled={busy} onClick={() => allowPrivate(item)}>
                    Use {item.withheldPrivate === 1 ? 'it' : 'them'} this once
                  </button>
                )}
              </div>
            )}
            {item.changes.map((change) => (
              <div key={change.fact.id + change.action} className="memchip">
                <span>
                  <b>{verb[change.action]}:</b> {change.fact.text}
                  {change.fact.sensitivity === 'private' && <span className="tag private">private</span>}
                </span>
                {item.undone.includes(change.fact.id) ? (
                  <span className="hint">Undone</span>
                ) : (
                  <button className="chip" onClick={() => void undo(item, change)}>
                    Undo
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {topError && <p className="error center" role="alert">{topError}</p>}

      <form className="composer" onSubmit={submit}>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder="Talk to Nefertiti…"
          rows={2}
          aria-label="Message"
          autoFocus
        />
        <div className="composer-row">
          <label className="inline">
            Model
            <select value={taskClass} onChange={(e) => setTaskClass(e.target.value as typeof taskClass)}>
              {CLASSES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {conversationId && (
            <button type="button" className="btn ghost sm" onClick={newConversation} disabled={busy}>
              New conversation
            </button>
          )}
          <button className="btn" disabled={busy || !draft.trim()}>
            {busy ? 'Thinking…' : 'Send'}
          </button>
        </div>
      </form>
    </section>
  );
}
