'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { classLabel } from '@ai-assist/core';
import { Formatted } from './formatted';
import { shortModel, type MessageRow } from './stream';
import { useVoice } from './voice';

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
  onAllowTopic,
}: {
  open: boolean;
  onClose: () => void;
  userName: string;
  busy: boolean;
  /** The reply to the last thing asked here, while it streams and after. */
  reply: MessageRow | null;
  /** Returns false if nothing was sent (she is still answering, for example). `spoken`: it was said aloud, so the answer is too. */
  onAsk: (text: string, spoken?: boolean) => boolean;
  onAllowPrivate: (row: MessageRow) => void;
  onAllowTopic: (row: MessageRow, topic: { id: string; name: string }) => void;
}) {
  const [draft, setDraft] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const voice = useVoice(open);
  /** The reply to read aloud when it finishes: set when the question was spoken. */
  const speakNext = useRef(false);
  const spokenId = useRef<string | null>(null);

  /** How many stretches of which reply have been handed to the player. */
  const fed = useRef({ key: '', n: 0 });
  const { enqueue } = voice;

  // A spoken question gets a spoken answer, a sentence or two at a time while it is still being written.
  useEffect(() => {
    if (!open || !reply?.speech || !speakNext.current) return;
    if (fed.current.key !== reply.key) fed.current = { key: reply.key, n: 0 };
    for (; fed.current.n < reply.speech.length; fed.current.n++) enqueue(reply.speech[fed.current.n]!);
  }, [open, reply, enqueue]);

  // If the server sent no speech along the way (an older server), read the whole reply once it is complete.
  useEffect(() => {
    if (!open || !reply || reply.pending || reply.error || !reply.id || !reply.content) return;
    if (!speakNext.current || spokenId.current === reply.id) return;
    speakNext.current = false;
    spokenId.current = reply.id;
    if (voice.hasVoice && !reply.speech?.length) voice.play(reply.id);
  }, [open, reply, voice]);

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

  function talk() {
    if (voice.recording) return voice.stop();
    void voice.start((text) => {
      if (onAsk(text, true)) {
        setAsked(text);
        speakNext.current = true;
      } else {
        // She was still answering: leave the words in the box instead of losing them.
        setDraft(text);
      }
    });
  }
  const speaking = voice.speaking || Boolean(shown?.id && voice.playing === shown.id);

  return createPortal(
    <div className="presence" role="dialog" aria-modal="true" aria-label="Ask Nefertiti" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="presence-box">
        <div className={`orb${busy || voice.transcribing ? ' thinking' : ''}${voice.recording ? ' listening' : ''}`} aria-hidden />
        {voice.recording ? (
          <p className="presence-lede" aria-live="polite">I’m listening…</p>
        ) : voice.transcribing ? (
          <p className="presence-lede">Got it…</p>
        ) : (
          !asked && <p className="presence-lede">Go ahead, {userName}.</p>
        )}
        {(voice.recording || voice.transcribing) && voice.heard ? <p className="presence-asked heard">{voice.heard}</p> : asked && <p className="presence-asked">{asked}</p>}
        {shown && !voice.recording && !(voice.transcribing && voice.heard) && (
          <div className="presence-reply" aria-live="polite">
            {shown.content ? <Formatted text={shown.content} /> : shown.pending ? <span className="typing">…</span> : null}
            {shown.error && <p className="error" role="alert">{shown.error}</p>}
            {shown.model && !shown.pending && (
              <div className="meta">
                {shortModel(shown.model)}
                {classLabel(shown.taskClass, shown.steppedFrom)}
                {shown.notice ? ` · ${shown.notice}` : ''}
              </div>
            )}
            {voice.available && shown.content && !shown.error && (speaking || (shown.id && !shown.pending)) && (
              <div className="meta">
                {voice.hasVoice ? (
                  <button className="chip" onClick={() => (speaking ? voice.stopPlaying() : shown.id && voice.play(shown.id))}>
                    {speaking ? 'Stop' : 'Hear it'}
                  </button>
                ) : (
                  'Choose my voice under Me to hear replies.'
                )}
              </div>
            )}
            {shown.withheldPrivate > 0 && !shown.pending && shown.id && (
              <div className="gate">
                <span>
                  I held back {shown.withheldPrivate} private {shown.withheldPrivate === 1 ? 'memory or note' : 'memories or notes'}.
                </span>
                <span className="gate-choices">
                  <button className="chip gold" disabled={busy} onClick={() => onAllowPrivate(shown)}>
                    Use {shown.withheldPrivate === 1 ? 'it' : 'them'} this once
                  </button>
                  {shown.withheldTopics.map((t) => (
                    <button key={t.id} className="chip" disabled={busy} title={`From now on, use private memories and notes that name ${t.name} whenever they are relevant, without asking. Undo it under Me.`} onClick={() => onAllowTopic(shown, t)}>
                      Always for {t.name}
                    </button>
                  ))}
                </span>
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
          {voice.available && (
            <button type="button" className={`btn mic${voice.recording ? ' on' : ''}`} disabled={voice.transcribing || (busy && !voice.recording)} onClick={talk} aria-pressed={voice.recording}>
              {voice.recording ? 'Stop and send' : voice.transcribing ? 'Hearing…' : 'Talk'}
            </button>
          )}
          <button className="btn" disabled={busy || !draft.trim()}>
            {busy ? 'Thinking…' : 'Ask'}
          </button>
        </form>
        {voice.error && <p className="error" role="alert">{voice.error}</p>}
        <p className="hint">
          Esc to close · everything said here is on your Stream
        </p>
      </div>
    </div>,
    document.body,
  );
}
