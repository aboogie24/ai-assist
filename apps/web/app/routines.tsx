'use client';

import { ROUTINE_LIMITS, routineKind, routineWhen, type Errand, type Routine, type RoutineCadence } from '@ai-assist/core';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from './api';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface When {
  cadence: RoutineCadence;
  weekday: number | null;
  at: string;
}

/** How often and at what time: every day, weekdays, or one day a week. */
export function WhenPicker({ value, onChange, disabled }: { value: When; onChange: (next: When) => void; disabled?: boolean }) {
  return (
    <span className="routine-when">
      <select aria-label="How often" value={value.cadence} disabled={disabled} onChange={(e) => onChange({ ...value, cadence: e.target.value as RoutineCadence, weekday: e.target.value === 'weekly' ? (value.weekday ?? 1) : null })}>
        <option value="daily">Every day</option>
        <option value="weekdays">Weekdays</option>
        <option value="weekly">Once a week</option>
      </select>
      {value.cadence === 'weekly' && (
        <select aria-label="Which day" value={value.weekday ?? 1} disabled={disabled} onChange={(e) => onChange({ ...value, weekday: Number(e.target.value) })}>
          {DAYS.map((d, i) => (
            <option key={d} value={i}>
              {d}
            </option>
          ))}
        </select>
      )}
      <input type="time" aria-label="At what time" value={value.at} disabled={disabled} onChange={(e) => e.target.value && onChange({ ...value, at: e.target.value })} />
    </span>
  );
}

const WEB_CHOICES: { value: string; label: string }[] = [
  { value: 'auto', label: 'Web or my things, as it needs' },
  { value: 'web', label: 'Search the web' },
  { value: 'own', label: 'Work with my things' },
];
const webOf = (v: string): boolean | null => (v === 'web' ? true : v === 'own' ? false : null);
const choiceOf = (web: boolean | null) => (web === true ? 'web' : web === false ? 'own' : 'auto');

/**
 * The card on a reply that offered a routine. Nothing is kept until Save; the time can be changed first, and
 * "Just once now" answers the request once instead.
 */
export function RoutineCard({ routine, busy, onChange, onJustOnce }: { routine: Routine; busy: boolean; onChange: (next: Routine) => void; onJustOnce: () => void }) {
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [when, setWhen] = useState<When>({ cadence: routine.cadence, weekday: routine.weekday, at: routine.at });
  const [error, setError] = useState<string | null>(null);

  if (routine.status === 'saved') {
    return (
      <div className="action errand done" role="group" aria-label="A routine">
        <div className="action-head">
          <strong>{routine.text}</strong>
          <span className="tag ok">Routine</span>
        </div>
        <p className="hint">
          {routineWhen(routine)} · {routineKind(routine.web)}. The results collect in a conversation of their own.
        </p>
      </div>
    );
  }

  const save = () => {
    setWorking(true);
    setError(null);
    api.saveRoutine(routine.id, when).then(onChange, (err) => setError(errorText(err))).finally(() => setWorking(false));
  };
  return (
    <div className="action errand offered" role="group" aria-label="A routine she offered">
      <div className="action-head">
        <strong>{routine.text}</strong>
      </div>
      <p className="hint">
        {routineWhen(when)} · {routineKind(routine.web)}. Each run is an errand: I change nothing, private memories stay out, and I notify you when it is done.
      </p>
      {editing && <WhenPicker value={when} onChange={setWhen} disabled={working} />}
      <div className="chips">
        <button type="button" className="chip gold" disabled={working || busy} onClick={save}>
          {working ? 'Saving…' : 'Save routine'}
        </button>
        {!editing && (
          <button type="button" className="chip" disabled={working || busy} onClick={() => setEditing(true)}>
            Change time
          </button>
        )}
        <button type="button" className="chip" disabled={working || busy} onClick={onJustOnce}>
          Just once now
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** On a finished errand: make it a routine, so it runs again at a set time. */
export function RepeatErrand({ errand, onChange }: { errand: Errand; onChange: (next: Errand) => void }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<When>({ cadence: 'weekdays', weekday: null, at: '08:00' });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (errand.routineId) return <p className="hint">This is part of a routine. See Me, On her own.</p>;
  if (!open)
    return (
      <div className="chips">
        <button type="button" className="chip" onClick={() => setOpen(true)}>
          Repeat this
        </button>
      </div>
    );
  const save = () => {
    setWorking(true);
    setError(null);
    api.addRoutine({ fromErrand: errand.id, ...when }).then((made) => onChange({ ...errand, routineId: made.id }), (err) => setError(errorText(err))).finally(() => setWorking(false));
  };
  return (
    <>
      <div className="chips">
        <span className="hint">Run it</span>
        <WhenPicker value={when} onChange={setWhen} disabled={working} />
        <button type="button" className="chip gold" disabled={working} onClick={save}>
          {working ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="chip" disabled={working} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

const ago = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? `today at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
};

/** Me → On her own: the routines she keeps, and a form for a new one. */
export function RoutinesPanel({ active, timezone }: { active: boolean; timezone: string | null }) {
  const [list, setList] = useState<Routine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [when, setWhen] = useState<When>({ cadence: 'daily', weekday: null, at: '08:00' });
  const [web, setWeb] = useState('auto');

  useEffect(() => {
    if (!active) return;
    api.routines().then(setList, (err) => setError(errorText(err)));
  }, [active]);

  const put = (next: Routine) => setList((all) => (all ?? []).map((r) => (r.id === next.id ? next : r)));
  const act = (id: string, work: Promise<Routine>, done?: string) => {
    setBusy(id);
    setError(null);
    setNote(null);
    work
      .then((next) => {
        put(next);
        if (done) setNote(done);
      }, (err) => setError(errorText(err)))
      .finally(() => setBusy(null));
  };

  function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy('new');
    setError(null);
    setNote(null);
    api
      .addRoutine({ text: text.trim(), ...when, web: webOf(web) })
      .then((made) => {
        setList((all) => [...(all ?? []), made]);
        setText('');
      }, (err) => setError(errorText(err)))
      .finally(() => setBusy(null));
  }

  function remove(r: Routine) {
    if (!window.confirm('Delete this routine? What it has already written stays in its conversation.')) return;
    setBusy(r.id);
    setError(null);
    api.deleteRoutine(r.id).then(() => setList((all) => (all ?? []).filter((x) => x.id !== r.id)), (err) => setError(errorText(err))).finally(() => setBusy(null));
  }

  const full = (list?.length ?? 0) >= ROUTINE_LIMITS.count;
  return (
    <>
      <h2>Routines</h2>
      <p className="hint">
        Things I do again and again at a set time, whether or not the switch above is on. Each run is an errand: it reads the web or works with your own things, changes nothing without your say, and counts against your budget. You can also ask
        for one in the conversation, or press Repeat this on a finished errand.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card routines">
        {list === null ? (
          <p className="hint">…</p>
        ) : list.length === 0 ? (
          <p className="hint">No routines yet. Add your first one below.</p>
        ) : (
          <ul className="routine-list">
            {list.map((r) => (
              <li key={r.id} className={r.enabled ? '' : 'paused'}>
                <div className="routine-main">
                  <strong>{r.text}</strong>
                  <span className="hint">
                    {routineWhen(r)} · {routineKind(r.web)}
                    {r.lastRunAt ? ` · last ran ${ago(r.lastRunAt)}, see its conversation in the Stream` : ' · has not run yet'}
                    {!r.enabled && ' · paused'}
                  </span>
                  {r.problem && <span className="hint warn">{r.problem}</span>}
                  {editing === r.id && (
                    <span className="chips tight">
                      <WhenPicker value={r} disabled={busy === r.id} onChange={(next) => act(r.id, api.setRoutine(r.id, next))} />
                      <select aria-label="What it uses" value={choiceOf(r.web)} disabled={busy === r.id} onChange={(e) => act(r.id, api.setRoutine(r.id, { web: webOf(e.target.value) }))}>
                        {WEB_CHOICES.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </span>
                  )}
                </div>
                <div className="chips tight">
                  <button type="button" className="chip" disabled={busy === r.id} onClick={() => act(r.id, api.setRoutine(r.id, { enabled: !r.enabled }))}>
                    {r.enabled ? 'Pause' : 'Resume'}
                  </button>
                  <button type="button" className="chip" disabled={busy === r.id} onClick={() => act(r.id, api.runRoutine(r.id), 'Started. The result will be in its conversation.')}>
                    Run now
                  </button>
                  <button type="button" className={`chip${editing === r.id ? ' on' : ''}`} onClick={() => setEditing(editing === r.id ? null : r.id)}>
                    {editing === r.id ? 'Done' : 'Change'}
                  </button>
                  <button type="button" className="chip danger" disabled={busy === r.id} onClick={() => remove(r)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {note && <p className="hint">{note}</p>}
        <form className="routine-new" onSubmit={add}>
          <input type="text" aria-label="What to do each time" placeholder="Check the forecast and tell me if it will rain" maxLength={ROUTINE_LIMITS.text} value={text} disabled={full} onChange={(e) => setText(e.target.value)} />
          <div className="chips tight">
            <WhenPicker value={when} onChange={setWhen} disabled={full} />
            <select aria-label="What it uses" value={web} disabled={full} onChange={(e) => setWeb(e.target.value)}>
              {WEB_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <button type="submit" className="chip gold" disabled={full || busy === 'new' || !text.trim()}>
              {busy === 'new' ? 'Adding…' : 'Add routine'}
            </button>
          </div>
          <p className="hint">{full ? `You have ${ROUTINE_LIMITS.count} routines, which is the most I keep. Delete one to add another.` : timezone ? `Times are in ${timezone}. A run missed while the server was off still happens if it is under six hours late.` : ''}</p>
        </form>
      </div>
    </>
  );
}
