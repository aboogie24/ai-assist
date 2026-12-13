'use client';

import type { Errand } from '@ai-assist/core';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';
import { RepeatErrand } from './routines';

const LIVE = new Set<Errand['status']>(['queued', 'running']);
const SHOWN_STEPS = 4;

/** How long it has been going, in whole minutes: "under a minute", "2 min". */
export function elapsed(errand: Pick<Errand, 'startedAt' | 'finishedAt'>, now = Date.now()): string {
  if (!errand.startedAt) return '';
  const minutes = Math.floor(((errand.finishedAt ? new Date(errand.finishedAt).getTime() : now) - new Date(errand.startedAt).getTime()) / 60_000);
  return minutes < 1 ? 'under a minute' : `${minutes} min`;
}

/** What kind of errand it turned out to be, once that is settled. */
const kindLine = (errand: Errand) => (errand.web === null ? '' : errand.web ? 'Reading the web, so nothing private is in front of me.' : 'Working with your own things, off the web. Private memories stay out.');

/**
 * The card on a reply that offered or started an errand: accept it, watch what she does, stop it. While it is
 * under way the card asks the server every few seconds, so it keeps up in a tab left open.
 */
export function ErrandCard({ errand, busy, onChange, onAnswerNow, onFinished }: { errand: Errand; busy: boolean; onChange: (next: Errand) => void; onAnswerNow: () => void; onFinished: () => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = LIVE.has(errand.status);
  const latest = useRef({ onChange, onFinished });
  latest.current = { onChange, onFinished };

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      api.errand(errand.id).then(
        (next) => {
          latest.current.onChange(next);
          // The result is a new reply further down: fetch it.
          if (next.status === 'done' || next.status === 'failed') latest.current.onFinished();
        },
        () => {},
      );
    }, 2500);
    return () => clearInterval(timer);
  }, [errand.id, live]);

  const act = (work: Promise<Errand>) => {
    setWorking(true);
    setError(null);
    work.then(onChange, (err) => setError(errorText(err))).finally(() => setWorking(false));
  };

  const head =
    errand.status === 'offered' ? 'Work on this in the background' : errand.status === 'queued' ? 'Waiting to start' : errand.status === 'running' ? `Working on it · ${elapsed(errand)}` : errand.status === 'done' ? `Finished in ${elapsed(errand)}` : errand.status === 'stopped' ? 'Stopped' : 'Not finished';
  const steps = errand.steps.slice(-SHOWN_STEPS);
  return (
    <div className={`action errand ${errand.status}`} role="group" aria-label="An errand">
      <div className="action-head">
        <strong>{head}</strong>
        {live && (
          <button type="button" className="chip" disabled={working} onClick={() => act(api.stopErrand(errand.id))}>
            Stop
          </button>
        )}
        {errand.status === 'done' && <span className="tag ok">Done</span>}
        {errand.status === 'failed' && <span className="tag private">Did not finish</span>}
      </div>
      {errand.status === 'offered' && (
        <>
          <p className="hint">I take up to {errand.maxMinutes} {errand.maxMinutes === 1 ? 'minute' : 'minutes'}, show you each step, and notify you when it is done. I change nothing while I work, and private memories stay out.</p>
          <div className="chips">
            <button type="button" className="chip gold" disabled={working || busy} onClick={() => act(api.acceptErrand(errand.id))}>
              {working ? 'Starting…' : 'Start'}
            </button>
            <button type="button" className="chip" disabled={working || busy} onClick={onAnswerNow}>
              Answer now instead
            </button>
          </div>
        </>
      )}
      {live && kindLine(errand) && <p className="hint">{kindLine(errand)}</p>}
      {live && steps.length > 0 && (
        <ul className="errand-steps" aria-live="polite">
          {errand.steps.length > steps.length && <li>…and {errand.steps.length - steps.length} earlier</li>}
          {steps.map((s) => (
            <li key={s.at + s.text}>{s.text}</li>
          ))}
        </ul>
      )}
      {errand.status === 'queued' && <p className="hint">This starts in a moment, or after the errand that is running now. They go one at a time.</p>}
      {errand.status === 'done' && <p className="hint">{errand.steps.length > 0 ? `${errand.steps.length} ${errand.steps.length === 1 ? 'step' : 'steps'}. ` : ''}The result is the next reply from me below.</p>}
      {errand.status === 'done' && <RepeatErrand errand={errand} onChange={onChange} />}
      {errand.status === 'failed' && <p className="hint">{errand.problem ?? 'Something went wrong while I was working on this.'}</p>}
      {errand.status === 'stopped' && <p className="hint">You stopped this. Ask again whenever you want it.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
