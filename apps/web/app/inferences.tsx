'use client';

import type { InferenceInfo, InferencePage } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

/** One conclusion and the statements it rests on. */
export function InferenceLine({ item, onRefuse }: { item: InferenceInfo; onRefuse?: () => void }) {
  return (
    <li className="fact inference">
      <div>
        {item.text} {item.sensitivity === 'private' && <span className="tag private">private</span>}
        {item.because.length > 0 && <div className="src">because {item.because.map((b) => b.replace(/^You are/, 'you are')).join(', and ')}</div>}
      </div>
      {onRefuse && (
        <button className="chip" onClick={onRefuse} title="Tell me this is wrong; I will not conclude it again">
          Not right
        </button>
      )}
    </li>
  );
}

/**
 * Me → Memory: what she has worked out from your memories rather than been told. Folded away until asked for,
 * because the list can be long; each line says why, and a wrong one can be struck out for good.
 */
export function Inferences({ active, version }: { active: boolean; version: number }) {
  const [page, setPage] = useState<InferencePage | null>(null);
  const [open, setOpen] = useState(false);
  const [showRefused, setShowRefused] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    api.inferences().then(setPage, (err) => setError(errorText(err)));
  }, [active, version]);

  const act = (fn: () => Promise<InferencePage>) => {
    setError(null);
    fn().then(setPage, (err) => setError(errorText(err)));
  };

  if (!page || (page.inferred.length === 0 && page.refused.length === 0)) return null;
  return (
    <div className="worked">
      <div className="panel-head">
        <h2>What I have worked out</h2>
        <button className="chip" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : `Show ${page.inferred.length}`}
        </button>
      </div>
      <p className="hint">
        Things you never said outright that follow from what you did say: your mother is your children’s grandmother, a colleague shares your manager, someone’s age has moved on since you told me. I work these out on your server, and a conclusion
        resting on a private memory is private too.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {open && (
        <>
          {page.inferred.length === 0 && <p className="hint pad">Nothing follows from your memories yet.</p>}
          <ul className="facts">
            {page.inferred.map((i) => (
              <InferenceLine key={i.key} item={i} onRefuse={() => act(() => api.refuseInference(i.key))} />
            ))}
          </ul>
          {page.refused.length > 0 && (
            <>
              <div className="chips">
                <button className="chip" aria-expanded={showRefused} onClick={() => setShowRefused(!showRefused)}>
                  {showRefused ? 'Hide' : 'Show'} {page.refused.length} you said {page.refused.length === 1 ? 'was' : 'were'} wrong
                </button>
              </div>
              {showRefused && (
                <ul className="facts">
                  {page.refused.map((r) => (
                    <li key={r.key} className="fact inference">
                      <span className="struck">{r.text}</span>
                      <button className="chip" onClick={() => act(() => api.restoreInference(r.key))}>
                        Bring back
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
