'use client';

import type { TidyPage, TidySuggestion } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

const TITLE: Record<TidySuggestion['kind'], string> = {
  merge: 'These say the same thing',
  condense: 'These old ones could be said in fewer words',
  conflict: 'These cannot both be true',
  learn: 'Worth remembering?',
};
const KIND: Record<string, string> = { file: 'file', note: 'note', card: 'card', event: 'event', email: 'mail' };

/**
 * Me → Memory: suggestions for tidying memory, found at night. Nothing changes until one is accepted, and an
 * accepted one can be undone for a day. Shown only when there is something to decide or undo.
 */
export function Tidy({ active, version, onChanged }: { active: boolean; version: number; onChanged: () => void }) {
  const [page, setPage] = useState<TidyPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    api.tidy().then(setPage, (err) => setError(errorText(err)));
  }, [active, version]);

  const act = async (fn: () => Promise<TidyPage>, changesMemory: boolean, after?: (next: TidyPage) => void) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const next = await fn();
      setPage(next);
      after?.(next);
      if (changesMemory) onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!page) return error ? <p className="error" role="alert">{error}</p> : null;
  const empty = page.suggestions.length === 0 && page.recent.length === 0;

  return (
    <>
      <h2>Suggestions{page.suggestions.length > 0 ? ` (${page.suggestions.length})` : ''}</h2>
      <p className="hint">
        Each night I look for memories that repeat each other, old ones that could be said in fewer words, and pairs that disagree. Things I find in a file you point me at, or in a source you let me learn from, land here too. Nothing changes unless you accept it here, and you can undo it for a day.{' '}
        {page.lastRun ? `Last looked ${page.lastRun}.` : 'I have not looked yet.'}
      </p>
      <div className="chips">
        <button className="chip" disabled={busy} onClick={() => void act(api.runTidy, false, (next) => setNote(next.suggestions.length ? null : 'Nothing to tidy.'))}>
          {busy ? 'Looking…' : 'Look now'}
        </button>
        {note && <span className="hint">{note}</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!empty && (
        <ul className="facts">
          {page.suggestions.map((s) => (
            <li key={s.id} className="fact tidy">
              <div>
                <b>{TITLE[s.kind]}</b>
                {s.kind !== 'learn' && <span className="tag">{s.foundBy === 'rule' ? 'same words' : 'read by the model'}</span>}
                {s.kind === 'learn' && (
                  <>
                    <div className="tidy-new">
                      {s.subject !== 'You' && <span className="src-inline">{s.subject}: </span>}
                      {s.text}
                      {s.sensitivity === 'private' && <span className="tag private">private</span>}
                    </div>
                    {s.source && (
                      <div className="src">
                        From the {KIND[s.source.kind] ?? s.source.kind} “{s.source.title}” ({s.source.from}). It says: “{s.quote}”
                      </div>
                    )}
                  </>
                )}
                {s.facts.map((f) => (
                  <div key={f.id} className="tidy-line">
                    <span>
                      {f.subject !== 'You' && <span className="src-inline">{f.subject}: </span>}
                      {f.text}
                      {f.sensitivity === 'private' && <span className="tag private">private</span>}
                      <span className="src-inline"> · {f.updatedAt.slice(0, 10)}</span>
                    </span>
                    {s.kind === 'conflict' && (
                      <button className="chip" disabled={busy} onClick={() => void act(() => api.acceptTidy(s.id, f.id), true)} title="Keep this one and forget the other">
                        This is true
                      </button>
                    )}
                  </div>
                ))}
                {(s.kind === 'merge' || s.kind === 'condense') && (
                  <div className="tidy-new">
                    <span className="src-inline">Would become: </span>
                    {s.text}
                  </div>
                )}
              </div>
              <div className="chips tight">
                {s.kind !== 'conflict' && (
                  <button className="chip gold" disabled={busy} onClick={() => void act(() => api.acceptTidy(s.id), true)}>
                    {s.kind === 'learn' ? 'Remember it' : 'Accept'}
                  </button>
                )}
                <button className="chip" disabled={busy} onClick={() => void act(() => api.dismissTidy(s.id), false)} title="Leave them as they are; I will not suggest this again">
                  {s.kind === 'conflict' ? 'Both are fine' : s.kind === 'learn' ? 'No' : 'Leave them'}
                </button>
              </div>
            </li>
          ))}
          {page.recent.map((s) => (
            <li key={s.id} className="fact tidy done">
              <div>
                {s.kind === 'learn' ? (
                  <>
                    <span className="src-inline">Remembered: </span>
                    {s.text}
                  </>
                ) : (
                  <>
                    <span className="src-inline">Tidied: </span>
                    {s.facts.length} memories about {s.facts[0]?.subject === 'You' ? 'you' : s.facts[0]?.subject ?? 'this'} said as one.
                  </>
                )}
              </div>
              <button className="chip" disabled={busy} onClick={() => void act(() => api.undoTidy(s.id), true)}>
                Undo
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
