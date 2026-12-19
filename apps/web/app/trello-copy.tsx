'use client';

import type { TrelloBoardChoice, TrelloCopyResult } from '@ai-assist/core';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Picks Trello boards and copies them into the owner's own board. Trello is only read. */
export function TrelloCopy({ connectorId, onClose, onCopied }: { connectorId: string; onClose: () => void; onCopied?: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const [boards, setBoards] = useState<TrelloBoardChoice[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TrelloCopyResult | null>(null);

  useEffect(() => {
    const el = box.current;
    if (el && !el.open) el.showModal();
  }, []);
  useEffect(() => {
    api.trelloBoards(connectorId).then(
      (all) => {
        setBoards(all);
        // The boards she already reads are the likely ones to bring over.
        setPicked(new Set(all.filter((b) => b.selected).map((b) => b.id)));
      },
      (err) => setError(errorText(err)),
    );
  }, [connectorId]);

  const copy = () => {
    setBusy(true);
    setError(null);
    api
      .copyTrelloBoards(connectorId, { boardIds: [...picked] })
      .then(
        (done) => {
          setResult(done);
          if (done.copied.length) onCopied?.();
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setBusy(false));
  };

  return (
    <dialog ref={box} className="modal" aria-labelledby="trello-copy-title" onClose={onClose} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="trello-copy">
        <div className="panel-head">
          <strong id="trello-copy-title">Copy boards from Trello</strong>
          <button type="button" className="modal-x" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {result ? (
          <>
            <ul className="trello-copy-list" aria-live="polite">
              {result.copied.map((b) => (
                <li key={b.name}>
                  <strong>{b.name}</strong> copied: {count(b.lists, 'list')}, {count(b.cards, 'card')}.{b.left.length > 0 && <span className="hint"> Left behind: {b.left.join('; ')}.</span>}
                </li>
              ))}
              {result.skipped.map((b) => (
                <li key={b.name}>
                  <strong>{b.name}</strong> not copied: {b.why}.
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button type="button" className="chip gold" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            {!boards && !error && <p className="hint">Reading your Trello boards…</p>}
            {boards?.length === 0 && <p className="hint">This Trello account has no open boards.</p>}
            {boards && boards.length > 0 && (
              <div className="trello-copy-list">
                {boards.map((b) => (
                  <label key={b.id} className="inline">
                    <input
                      type="checkbox"
                      checked={picked.has(b.id)}
                      disabled={busy}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(b.id);
                        else next.delete(b.id);
                        setPicked(next);
                      }}
                    />{' '}
                    {b.name}
                  </label>
                ))}
              </div>
            )}
            <p className="hint">Lists, cards, notes, due dates, labels and checklists come across. Trello is not changed, and the copies do not stay in step with it.</p>
            <div className="modal-actions">
              <button type="button" className="chip" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="chip gold" disabled={busy || picked.size === 0} onClick={copy}>
                {busy ? 'Copying…' : picked.size ? `Copy ${count(picked.size, 'board')}` : 'Copy'}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
