'use client';

import type { Nudge, ProactivePatch, ProactiveSettings } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KIND: Record<Nudge['kind'], string> = { brief: 'Brief', review: 'Review', due: 'Due', event: 'Soon' };
const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Me → On her own: whether she speaks first, and when. */
export function ProactivePanel({ active }: { active: boolean }) {
  const [s, setS] = useState<ProactiveSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!active) return;
    api.proactive().then(setS, (err) => setError(errorText(err)));
  }, [active]);

  async function save(patch: ProactivePatch) {
    setError(null);
    setNote(null);
    try {
      setS(await api.setProactive(patch));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function checkNow() {
    setChecking(true);
    setError(null);
    try {
      const { added } = await api.checkProactive();
      setNote(added === 0 ? 'Nothing new to raise right now.' : `Raised ${added} ${added === 1 ? 'thing' : 'things'}. See the Stream.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setChecking(false);
    }
  }

  const zone = browserZone();

  return (
    <>
      <h2>On her own</h2>
      <p className="hint">
        When this is on, I write you a brief each morning and a review each week without being asked, and I point out a card coming due or an event about to start. Briefs and reviews are model calls and count against your budget; the reminders
        are free and are worked out on your server.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {!s ? (
        <p className="hint">…</p>
      ) : (
        <div className="card proactive">
          <label className="inline">
            <input type="checkbox" checked={s.enabled} onChange={(e) => void save(e.target.checked ? { enabled: true, timezone: zone } : { enabled: false })} />
            <span>Let Nefertiti speak first</span>
          </label>
          {s.enabled && !s.modelReady && <p className="hint">No model is set up on this server, so briefs and reviews cannot be written. Reminders still work.</p>}
          <div className="proactive-grid">
            <label>
              Morning brief at
              <input type="time" value={s.briefAt} disabled={!s.enabled} onChange={(e) => e.target.value && void save({ briefAt: e.target.value })} />
            </label>
            <label>
              Weekly review on
              <select value={s.reviewDay} disabled={!s.enabled} onChange={(e) => void save({ reviewDay: Number(e.target.value) })}>
                {DAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Review at
              <input type="time" value={s.reviewAt} disabled={!s.enabled} onChange={(e) => e.target.value && void save({ reviewAt: e.target.value })} />
            </label>
            <label>
              Quiet from
              <input type="time" value={s.quietStart} disabled={!s.enabled} onChange={(e) => e.target.value && void save({ quietStart: e.target.value })} />
            </label>
            <label>
              Quiet until
              <input type="time" value={s.quietEnd} disabled={!s.enabled} onChange={(e) => e.target.value && void save({ quietEnd: e.target.value })} />
            </label>
          </div>
          <p className="hint">
            Times are in {s.timezone}.{' '}
            {s.enabled && s.timezone !== zone && (
              <button type="button" className="chip" onClick={() => void save({ timezone: zone })}>
                Use this device’s zone ({zone})
              </button>
            )}{' '}
            No reminders during quiet hours, and at most {s.maxPerDay} a day. A brief or review still arrives at the time you set, even if that is inside quiet hours.
          </p>
          {s.enabled && (
            <div className="chips">
              <button type="button" className="chip" disabled={checking} onClick={() => void checkNow()}>
                {checking ? 'Looking…' : 'Check now'}
              </button>
              {note && <span className="hint">{note}</span>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** What she has raised on her own, at the top of the Stream until dismissed. */
export function Nudges({ active, onFresh, onOpen }: { active: boolean; onFresh: () => void; onOpen?: (nudge: Nudge) => void }) {
  const [list, setList] = useState<Nudge[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef(onFresh);
  fresh.current = onFresh;

  const load = useCallback(async () => {
    try {
      const next = await api.nudges();
      // A brief or review that arrived while the page was open has also added messages to the Stream.
      if (seen.current && next.some((n) => n.messageId && !seen.current!.has(n.id))) fresh.current();
      seen.current = new Set(next.map((n) => n.id));
      setList(next);
    } catch {
      // The Stream shows its own errors; a missed poll just tries again.
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [active, load]);

  async function dismiss(id: string) {
    setList((all) => (id === 'all' ? [] : all.filter((n) => n.id !== id)));
    await api.dismissNudge(id).catch(() => void load());
  }

  if (list.length === 0) return null;
  return (
    <aside className="nudges" aria-label="Things Nefertiti raised">
      {list.slice(0, 4).map((n) => (
        <div key={n.id} className={`nudge ${n.kind}`}>
          <span className="tag">{KIND[n.kind]}</span>
          <div className="nudge-body">
            <strong>{n.title}</strong>
            <span className="hint">
              {timeOf(n.createdAt)} · {n.text}
            </span>
          </div>
          {n.messageId && onOpen && (
            <button type="button" className="chip" onClick={() => onOpen(n)}>
              Read
            </button>
          )}
          <button type="button" className="chip" aria-label={`Dismiss: ${n.title}`} onClick={() => void dismiss(n.id)}>
            ✕
          </button>
        </div>
      ))}
      {list.length > 1 && (
        <button type="button" className="chip" onClick={() => void dismiss('all')}>
          Clear all {list.length}
        </button>
      )}
    </aside>
  );
}
