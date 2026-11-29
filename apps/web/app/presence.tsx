'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { shortModel, type MessageRow } from './stream';

/**
 * Presence on the web: the command bar. One question, one answer, from anywhere in the app.
 * Everything said here lands on the Stream like any other moment.
 */
export function Presence({
  open,
  onClose,
  userName,
  busy,
  reply,
  onAsk,
  onAllowPrivate,
}: {
  open: boolean;
  onClose: () => void;
  userName: string;
  busy: boolean;
  /** The reply to the last thing asked here, while it streams and after. */
  reply: MessageRow | null;
  /** Returns false if nothing was sent (she is still answering, for example). */
  onAsk: (text: string) => boolean;
  onAllowPrivate: (row: MessageRow) => void;
}) {
  const [draft, setDraft] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    if (onAsk(text)) {
      setAsked(text);
      setDraft('');
    }
  }

  const shown = asked ? reply : null;

  return createPortal(
    <div className="presence" role="dialog" aria-modal="true" aria-label="Ask Nefertiti" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="presence-box">
        <div className={`orb${busy ? ' thinking' : ''}`} aria-hidden />
        {!asked && <p className="presence-lede">Go ahead, {userName}.</p>}
        {asked && <p className="presence-asked">{asked}</p>}
        {shown && (
          <div className="presence-reply" aria-live="polite">
            {shown.content || (shown.pending ? <span className="typing">…</span> : null)}
            {shown.error && <p className="error" role="alert">{shown.error}</p>}
            {shown.model && !shown.pending && (
              <div className="meta">
                {shortModel(shown.model)}
                {shown.taskClass ? ` · ${shown.taskClass}` : ''}
                {shown.notice ? ` · ${shown.notice}` : ''}
              </div>
            )}
            {shown.withheldPrivate > 0 && !shown.pending && shown.id && (
              <div className="gate">
                <span>
                  I held back {shown.withheldPrivate} private {shown.withheldPrivate === 1 ? 'memory' : 'memories'}.
                </span>
                <button className="chip gold" disabled={busy} onClick={() => onAllowPrivate(shown)}>
                  Use {shown.withheldPrivate === 1 ? 'it' : 'them'} this once
                </button>
              </div>
            )}
            {shown.changes.map((c) => (
              <div key={c.fact.id + c.action} className="memchip">
                <span>
                  <b>{c.action === 'add' ? 'Remembered' : c.action === 'update' ? 'Updated' : 'Forgot'}:</b> {c.fact.text}
                </span>
              </div>
            ))}
          </div>
        )}
        <form onSubmit={submit} className="presence-form">
          <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={asked ? 'Ask something else…' : 'Ask, or tell me something to keep…'} aria-label="Ask Nefertiti" />
          <button className="btn" disabled={busy || !draft.trim()}>
            {busy ? 'Thinking…' : 'Ask'}
          </button>
        </form>
        <p className="hint">
          Esc to close · everything said here is on your Stream
        </p>
      </div>
    </div>,
    document.body,
  );
}
