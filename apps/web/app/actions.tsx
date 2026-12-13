'use client';

import type { Action, Allowance } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

const TITLE: Record<Action['kind'], string> = { create_event: 'Add to your calendar', update_event: 'Change a calendar event', create_card: 'Add a Trello card', update_card: 'Change a Trello card', update_email: 'File an email', draft_email: 'Save an email draft', send_email: 'Send an email', use_tool: 'Run an outside tool', save_skill: 'Save a skill', unknown: 'Something I proposed' };
const CONFIRM: Record<Action['kind'], string> = { create_event: 'Add event', update_event: 'Change event', create_card: 'Add card', update_card: 'Change card', update_email: 'Do it', draft_email: 'Save draft', send_email: 'Send it', use_tool: 'Run it', save_skill: 'Save skill', unknown: 'Confirm' };
const DONE: Record<Action['kind'], string> = { create_event: 'Added to your calendar.', update_event: 'Event changed.', create_card: 'Card added.', update_card: 'Card changed.', update_email: 'Done.', draft_email: 'Draft saved. Nothing was sent.', send_email: 'Sent.', use_tool: 'It ran.', save_skill: 'Saved.', unknown: 'Done.' };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** "2026-12-02T15:00" as the owner would say it. The string is already on their clock, so no zone is applied. */
function when(local: string): string {
  if (!local) return '';
  const timed = local.length > 10;
  const d = new Date(timed ? `${local}:00Z` : `${local}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return local;
  return d.toLocaleString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', ...(timed ? { hour: 'numeric', minute: '2-digit' } : {}) });
}

/** The fields of an action, exactly as they will be used, for the owner to check before confirming. */
function rows(a: Action): [string, string][] {
  const p = a.payload;
  if (a.kind === 'use_tool') {
    const input = p.input && typeof p.input === 'object' ? (p.input as Record<string, unknown>) : {};
    const given = Object.entries(input).map(([k, v]): [string, string] => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
    return [['Tool', a.target], ...(given.length ? given : [['With', 'no inputs'] as [string, string]]), ['Mind', 'This runs on a server outside this one, with exactly these inputs. I cannot undo it from here.']];
  }
  if (a.kind === 'save_skill') return [['Skill', a.target], ['When to use it', str(p.description)], ['Instructions', str(p.body)], ['Mind', 'Once saved, I follow this whenever a message fits. You can edit or remove it under Me → Skills.']];
  if (a.kind === 'create_event') {
    const end = str(p.end);
    return [['What', str(p.title)], ['When', end ? `${when(str(p.start))} to ${when(end)}` : when(str(p.start)) + (str(p.start).length > 10 ? ' (one hour)' : ' (all day)')], ['Where', str(p.location)], ['Notes', str(p.notes)], ['Goes to', a.target]];
  }
  if (a.kind === 'update_event') {
    const start = str(p.start);
    const end = str(p.end);
    return [
      ['Event', a.target],
      ['New title', str(p.title)],
      ['New time', start ? (end ? `${when(start)} to ${when(end)}` : `${when(start)} (same length as now)`) : ''],
      ['New place', str(p.location)],
      ['New notes', typeof p.notes === 'string' ? (p.notes ? p.notes : '(cleared)') : ''],
      ['Mind', typeof p.notes === 'string' ? 'These notes replace everything in the event’s description now.' : ''],
    ];
  }
  if (a.kind === 'update_card') {
    return [
      ['Card', a.target],
      ['New title', str(p.title)],
      ['New notes', typeof p.notes === 'string' ? p.notes || '(cleared)' : ''],
      ['New due date', typeof p.due === 'string' ? (p.due ? when(p.due) : '(removed)') : ''],
      ['Move to list', str(p.list)],
      ['Mark', typeof p.done === 'boolean' ? (p.done ? 'Complete' : 'Not complete') : ''],
      ['Archive', p.archive === true ? 'Yes. It leaves the board and can be sent back from Trello’s archive.' : ''],
      ['Add comment', str(p.comment)],
      ['Mind', typeof p.notes === 'string' ? 'These notes replace everything in the card’s description now.' : ''],
    ];
  }
  if (a.kind === 'update_email') {
    const does = [p.read === true ? 'Mark as read' : p.read === false ? 'Mark as unread' : '', p.star === true ? 'Star' : p.star === false ? 'Remove the star' : '', p.archive === true ? 'Archive (out of the inbox, kept in All Mail)' : '', p.trash === true ? 'Move to Trash (Gmail empties Trash after 30 days)' : ''];
    return [['Message', a.target], ['Do', does.filter(Boolean).join('; ')]];
  }
  if (a.kind === 'create_card') return [['Card', str(p.title)], ['Due', when(str(p.due))], ['Notes', str(p.notes)], ['Goes to', a.target]];
  return [['To', Array.isArray(p.to) ? p.to.join(', ') : ''], ['Subject', str(p.subject)], ['Message', str(p.body)], ['Goes to', a.target]];
}

/** Something she proposed. Nothing has happened yet; Confirm does it, Cancel drops it. */
export function ActionCard({ action, onChange, locked = false }: { action: Action; onChange: (next: Action) => void; locked?: boolean }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(confirm: boolean, always = false) {
    setWorking(true);
    setError(null);
    try {
      onChange(await (confirm ? api.confirmAction(action.id, always) : api.cancelAction(action.id)));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  // A kind this page has never heard of: the page was left open while the server was updated.
  if (action.kind === 'unknown') {
    return (
      <div className={`action ${action.status}`} role="group" aria-label={TITLE.unknown}>
        <div className="action-head">
          <strong>{TITLE.unknown}</strong>
          {action.status === 'proposed' && <span className="tag">Not done yet</span>}
        </div>
        <p className="hint">This page is older than the server, so it cannot show what I proposed{action.target ? ` (${action.target})` : ''}. Reload the page to see it. Nothing has been done.</p>
        <div className="chips">
          <button type="button" className="chip gold" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  const sending = action.kind === 'send_email' || (action.kind === 'update_email' && action.payload.trash === true) || (action.kind === 'update_card' && action.payload.archive === true);
  const sends = action.kind === 'send_email';
  // Taking the standing permission back: she asks again from the next time on. What was done stays done.
  async function askAgain() {
    if (!action.allowanceId) return;
    setWorking(true);
    setError(null);
    try {
      await api.deleteAllowance(action.allowanceId);
      onChange({ ...action, allowanceId: null });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }
  return (
    <div className={`action ${action.status}${sending ? ' sending' : ''}`} role="group" aria-label={TITLE[action.kind]}>
      <div className="action-head">
        <strong>{TITLE[action.kind]}</strong>
        {action.status === 'proposed' && <span className="tag">Not done yet</span>}
        {action.status === 'done' && <span className="tag ok">{action.auto ? 'Done without asking' : 'Done'}</span>}
        {action.status === 'cancelled' && <span className="tag">Cancelled</span>}
        {action.status === 'failed' && <span className="tag private">Did not go through</span>}
        {action.status === 'running' && <span className="tag">Working…</span>}
      </div>
      <dl>
        {rows(action)
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {action.status === 'proposed' && (
        <>
          {sends && <p className="hint">This sends from your address as soon as you confirm, and cannot be taken back.</p>}
          <div className="chips">
            <button type="button" className={`chip ${sending ? 'danger' : 'gold'}`} disabled={working || locked} onClick={() => void decide(true)}>
              {working ? 'Working…' : CONFIRM[action.kind]}
            </button>
            <button type="button" className="chip" disabled={working || locked} onClick={() => void decide(false)}>
              Cancel
            </button>
            {action.standing && (
              <button type="button" className="chip" disabled={working || locked} onClick={() => void decide(true, true)}>
                {CONFIRM[action.kind]}, and stop asking
              </button>
            )}
            <span className="hint">To change it, tell me what to change.</span>
          </div>
          {action.standing && <p className="hint">“Stop asking” covers only this: {action.standing}. You can take it back under Me, in On her own.</p>}
        </>
      )}
      {action.status === 'done' && (
        <p className="hint">
          {DONE[action.kind]}{' '}
          {action.resultUrl && (
            <a href={action.resultUrl} target="_blank" rel="noreferrer noopener">
              Open it
            </a>
          )}
        </p>
      )}
      {action.status === 'done' && action.allowanceId && (
        <div className="chips">
          <span className="hint">{action.auto ? 'You said I need not ask for this' : 'I will not ask for this again'}{action.standing ? `: ${action.standing}.` : '.'}</span>
          <button type="button" className="chip" disabled={working} onClick={() => void askAgain()}>
            Ask me next time
          </button>
        </div>
      )}
      {action.status === 'done' && action.auto && !action.allowanceId && <p className="hint">I will ask next time.</p>}
      {action.status === 'done' && action.result && <pre className="action-result">{action.result}</pre>}
      {(action.status === 'failed' || action.status === 'cancelled') && action.error && <p className="hint">{action.error}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** Sending mail cannot be taken back, so it is never part of "confirm all": it keeps its own button. */
const together = (a: Action) => a.status === 'proposed' && a.kind !== 'send_email' && a.kind !== 'unknown';

/**
 * Everything one reply proposed. With two or more waiting, one press confirms them all, one after another,
 * each card showing how it went. Every card still shows exactly what it will do, and can be decided on its own.
 */
export function ActionCards({ actions, onChange }: { actions: Action[]; onChange: (next: Action) => void }) {
  const [run, setRun] = useState<{ at: number; of: number; confirm: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waiting = actions.filter(together);
  const failed = actions.filter((a) => a.status === 'failed').length;

  async function all(confirm: boolean) {
    const todo = waiting;
    setError(null);
    try {
      for (let i = 0; i < todo.length; i++) {
        setRun({ at: i + 1, of: todo.length, confirm });
        // One that does not go through is marked on its own card; the rest still run.
        onChange(await (confirm ? api.confirmAction(todo[i]!.id) : api.cancelAction(todo[i]!.id)));
      }
    } catch (err) {
      setError(`${errorText(err)} I stopped there; the ones still marked “Not done yet” have not been done.`);
    } finally {
      setRun(null);
    }
  }

  return (
    <>
      {(waiting.length > 1 || run) && (
        <div className="action-all" role="group" aria-label="All proposed actions">
          <span>{run ? `${run.confirm ? 'Doing' : 'Cancelling'} ${run.at} of ${run.of}…` : `${waiting.length} things are waiting for you. Each is listed below, exactly as it will be done.`}</span>
          <div className="chips">
            <button type="button" className="chip gold" disabled={Boolean(run)} onClick={() => void all(true)}>
              {run?.confirm ? 'Working…' : `Confirm all ${waiting.length}`}
            </button>
            <button type="button" className="chip" disabled={Boolean(run)} onClick={() => void all(false)}>
              Cancel all
            </button>
          </div>
        </div>
      )}
      {!run && failed > 0 && actions.length > 1 && <p className="hint">{failed} of {actions.length} did not go through. The reason is on each card.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {actions.map((action) => (
        <ActionCard key={action.id} action={action} onChange={onChange} locked={Boolean(run)} />
      ))}
    </>
  );
}


const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** Me → On her own: what she may do without asking, each one given from a card, and a way to take it back. */
export function AllowancesPanel({ active }: { active: boolean }) {
  const [list, setList] = useState<Allowance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    api.allowances().then(setList, (err) => setError(errorText(err)));
  }, [active]);

  function remove(a: Allowance) {
    setBusy(a.id);
    setError(null);
    api.deleteAllowance(a.id).then(() => setList((all) => (all ?? []).filter((x) => x.id !== a.id)), (err) => setError(errorText(err))).finally(() => setBusy(null));
  }

  return (
    <>
      <h2>Without asking</h2>
      <p className="hint">
        What I may do straight away when you ask, with no card to confirm. Each one comes from a card where you pressed “and stop asking”, and covers only what it says. I always ask before sending mail, moving anything to Trash, archiving a
        card, saving a skill, or running a tool that can destroy something. None of this applies to errands, routines, briefs or replies that read the web. One I have not used for 90 days lapses.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card routines">
        {list === null ? (
          <p className="hint">…</p>
        ) : list.length === 0 ? (
          <p className="hint">Nothing yet: I ask before every change.</p>
        ) : (
          <ul className="routine-list">
            {list.map((a) => (
              <li key={a.id}>
                <div className="routine-main">
                  <strong>{a.label}</strong>
                  <span className="hint">
                    {a.uses === 0 ? 'Not used yet' : `Used ${a.uses} ${a.uses === 1 ? 'time' : 'times'}${a.lastUsedAt ? `, last on ${day(a.lastUsedAt)}` : ''}`} · lapses {day(a.lapsesAt)} if unused
                  </span>
                </div>
                <div className="chips">
                  <button type="button" className="chip" disabled={busy === a.id} onClick={() => remove(a)}>
                    Ask me again
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
