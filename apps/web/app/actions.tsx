'use client';

import type { Action } from '@ai-assist/core';
import { useState } from 'react';
import { api, errorText } from './api';

const TITLE: Record<Action['kind'], string> = { create_event: 'Add to your calendar', update_event: 'Change a calendar event', create_card: 'Add a Trello card', draft_email: 'Save an email draft', send_email: 'Send an email' };
const CONFIRM: Record<Action['kind'], string> = { create_event: 'Add event', update_event: 'Change event', create_card: 'Add card', draft_email: 'Save draft', send_email: 'Send it' };
const DONE: Record<Action['kind'], string> = { create_event: 'Added to your calendar.', update_event: 'Event changed.', create_card: 'Card added.', draft_email: 'Draft saved. Nothing was sent.', send_email: 'Sent.' };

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
  if (a.kind === 'create_card') return [['Card', str(p.title)], ['Due', when(str(p.due))], ['Notes', str(p.notes)], ['Goes to', a.target]];
  return [['To', Array.isArray(p.to) ? p.to.join(', ') : ''], ['Subject', str(p.subject)], ['Message', str(p.body)], ['Goes to', a.target]];
}

/** Something she proposed. Nothing has happened yet; Confirm does it, Cancel drops it. */
export function ActionCard({ action, onChange }: { action: Action; onChange: (next: Action) => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(confirm: boolean) {
    setWorking(true);
    setError(null);
    try {
      onChange(await (confirm ? api.confirmAction(action.id) : api.cancelAction(action.id)));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  const sending = action.kind === 'send_email';
  return (
    <div className={`action ${action.status}${sending ? ' sending' : ''}`} role="group" aria-label={TITLE[action.kind]}>
      <div className="action-head">
        <strong>{TITLE[action.kind]}</strong>
        {action.status === 'proposed' && <span className="tag">Not done yet</span>}
        {action.status === 'done' && <span className="tag ok">Done</span>}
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
          {sending && <p className="hint">This sends from your address as soon as you confirm, and cannot be taken back.</p>}
          <div className="chips">
            <button type="button" className={`chip ${sending ? 'danger' : 'gold'}`} disabled={working} onClick={() => void decide(true)}>
              {working ? 'Working…' : CONFIRM[action.kind]}
            </button>
            <button type="button" className="chip" disabled={working} onClick={() => void decide(false)}>
              Cancel
            </button>
            <span className="hint">To change it, tell me what to change.</span>
          </div>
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
      {(action.status === 'failed' || action.status === 'cancelled') && action.error && <p className="hint">{action.error}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
