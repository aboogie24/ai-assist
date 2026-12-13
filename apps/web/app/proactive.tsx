'use client';

import type { Nudge, ProactivePatch, ProactiveSettings } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';
import { AllowancesPanel } from './actions';
import { RoutinesPanel } from './routines';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KIND: Record<Nudge['kind'], string> = { brief: 'Brief', review: 'Review', due: 'Due', event: 'Soon', notice: 'Noticed' };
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
              Her own look at
              <input type="time" value={s.noticeAt ?? ''} disabled={!s.enabled || s.noticeAt === null} onChange={(e) => e.target.value && void save({ noticeAt: e.target.value })} />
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
          <label className="inline">
            <input type="checkbox" checked={s.noticeAt !== null} disabled={!s.enabled} onChange={(e) => void save({ noticeAt: e.target.checked ? '15:00' : null })} />
            <span>Once a day, look over my day and tell me if something needs me (one model call; she sees only what is tagged normal)</span>
          </label>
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
          <BrowserPush active={active} />
        </div>
      )}
      <RoutinesPanel active={active} timezone={s?.timezone ?? null} />
      <AllowancesPanel active={active} />
    </>
  );
}

/** The server's key as the bytes a browser wants. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

type PushState = 'checking' | 'unsupported' | 'blocked' | 'off' | 'on';

/** Notifications in this browser, sent from your own server. Each browser is turned on separately. */
function BrowserPush({ active }: { active: boolean }) {
  const [state, setState] = useState<PushState>('checking');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const current = useCallback(async () => (await navigator.serviceWorker.getRegistration('/sw.js'))?.pushManager.getSubscription() ?? null, []);

  useEffect(() => {
    if (!active) return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return setState('unsupported');
    if (Notification.permission === 'denied') return setState('blocked');
    current().then(
      async (sub) => {
        // Tell the server again: it may have forgotten this browser, or been restored from a backup.
        if (sub) await api.subscribePush(sub.toJSON() as never).catch(() => {});
        setState(sub ? 'on' : 'off');
      },
      () => setState('off'),
    );
  }, [active, current]);

  async function turnOn() {
    setWorking(true);
    setError(null);
    setNote(null);
    try {
      if ((await Notification.requestPermission()) !== 'granted') return setState(Notification.permission === 'denied' ? 'blocked' : 'off');
      const { publicKey } = await api.push();
      await navigator.serviceWorker.register('/sw.js');
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
      await api.subscribePush(sub.toJSON() as never);
      setState('on');
    } catch (err) {
      setError(err instanceof DOMException ? 'This browser would not set up notifications. They are off in private windows, and some browsers need notifications allowed for the browser itself in your system settings.' : errorText(err));
    } finally {
      setWorking(false);
    }
  }

  async function turnOff() {
    setWorking(true);
    setError(null);
    setNote(null);
    try {
      const sub = await current();
      if (sub) {
        await api.unsubscribePush(sub.endpoint);
        await sub.unsubscribe();
      }
      setState('off');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  async function test() {
    setWorking(true);
    setError(null);
    try {
      await api.testPush();
      setNote('Sent. It should appear in a moment; if not, check that this browser may show notifications in your system settings.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="push">
      <strong>Notifications in this browser</strong>
      <p className="hint">
        So a brief or a reminder reaches you when this tab is in the background or closed, as long as the browser is running. Only the title is sent (“Standup starts at 3:44 PM”), encrypted for this browser, so the relay that carries it cannot
        read it. This does not reach your phone yet.
      </p>
      {state === 'unsupported' && <p className="hint">This browser cannot receive them.</p>}
      {state === 'blocked' && <p className="hint">Notifications are blocked for this site. Allow them in the browser’s site settings, then reload.</p>}
      {(state === 'off' || state === 'on') && (
        <div className="chips">
          {state === 'off' ? (
            <button type="button" className="chip gold" disabled={working} onClick={() => void turnOn()}>
              {working ? 'Setting up…' : 'Notify me here'}
            </button>
          ) : (
            <>
              <span className="tag">On in this browser</span>
              <button type="button" className="chip" disabled={working} onClick={() => void test()}>
                Send a test
              </button>
              <button type="button" className="chip" disabled={working} onClick={() => void turnOff()}>
                Turn off here
              </button>
            </>
          )}
        </div>
      )}
      {note && <p className="hint">{note}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** What she has raised on her own, at the top of the Stream until dismissed. */
export function Nudges({ active, onFresh, onRead, onAsk, busy }: { active: boolean; onFresh: () => void; onRead: (nudge: Nudge) => void; onAsk: (nudge: Nudge) => void; busy: boolean }) {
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

  /** A reminder from the task list, answered where it shows: finished, or put off. */
  async function answer(id: string, how: 'done' | 'hour' | 'tomorrow') {
    setList((all) => all.filter((n) => n.id !== id));
    await api.answerTaskNudge(id, how).catch(() => void load());
  }

  if (list.length === 0) return null;
  return (
    <aside className="nudges" aria-label="Things Nefertiti raised">
      {list.slice(0, 4).map((n) => (
        <div key={n.id} className={`nudge ${n.kind}${n.taskId ? ' task' : ''}`}>
          <span className="tag">{n.taskId ? 'Reminder' : KIND[n.kind]}</span>
          {n.messageId ? (
            // The card is only the first lines; the whole brief is a reply further down the Stream.
            <button type="button" className="nudge-body as-button" onClick={() => onRead(n)} title="Go to the full text in the Stream">
              <strong>{n.title}</strong>
              <span className="hint">
                {timeOf(n.createdAt)} · {n.text}
              </span>
            </button>
          ) : (
            <div className="nudge-body">
              <strong>{n.title}</strong>
              <span className="hint">
                {timeOf(n.createdAt)} · {n.text}
              </span>
            </div>
          )}
          {n.messageId ? (
            <button type="button" className="chip gold" onClick={() => onRead(n)}>
              Read
            </button>
          ) : n.taskId ? (
            <span className="nudge-answers">
              <button type="button" className="chip gold" onClick={() => void answer(n.id, 'done')}>
                Done
              </button>
              <button type="button" className="chip" onClick={() => void answer(n.id, 'hour')}>
                In an hour
              </button>
              <button type="button" className="chip" onClick={() => void answer(n.id, 'tomorrow')}>
                Tomorrow
              </button>
            </span>
          ) : (
            <>
              {n.url && (
                <a className="chip" href={n.url} target="_blank" rel="noreferrer noopener">
                  Open
                </a>
              )}
              <button type="button" className="chip gold" disabled={busy} onClick={() => onAsk(n)} title="Ask Nefertiti what she knows about this">
                Ask
              </button>
            </>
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
