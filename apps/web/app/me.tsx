'use client';

import type { Fact, Health, Sensitivity, UsageSummary, User } from '@ai-assist/core';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorText } from './api';

const money = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const SOURCE: Record<string, string> = { chat: 'From conversation', typed: 'Typed by you' };
const PURPOSE: Record<string, string> = { chat: 'Answer', classify: 'Choosing a model', extract: 'Checking what to remember' };

export function Me({ user, version, active, onChanged }: { user: User; version: number; active: boolean; onChanged: () => void }) {
  const [facts, setFacts] = useState<Fact[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | Sensitivity>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<Fact | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [f, u, h] = await Promise.all([api.facts(), api.usage(), api.health().catch(() => null)]);
      setFacts(f);
      setUsage(u);
      setHealth(h);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, version, load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return facts.filter((f) => (filter === 'all' || f.sensitivity === filter) && (!needle || `${f.text} ${f.subject}`.toLowerCase().includes(needle)));
  }, [facts, query, filter]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      // Bumps the shared version: this page reloads, and the Stream picks the change up too.
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  };

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const text = String(data.get('text') ?? '').trim();
    if (!text) return;
    const subject = String(data.get('subject') ?? '').trim();
    void act(async () => {
      await api.addFact({ text, subject: subject || undefined, sensitivity: data.get('private') ? 'private' : undefined });
      form.reset();
    });
  }

  function save(e: FormEvent<HTMLFormElement>, fact: Fact) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('text') ?? '').trim();
    if (!text) return;
    void act(async () => {
      await api.updateFact(fact.id, { text });
      setOpenId(null);
    });
  }

  const privateCount = facts.filter((f) => f.sensitivity === 'private').length;
  const pct = usage && usage.budgetUsd > 0 ? Math.min(100, (usage.monthSpendUsd / usage.budgetUsd) * 100) : 0;

  return (
    <section className="me">
      <p className="hint">Everything I know about you, {user.name}</p>
      <h1>Me</h1>

      <div className="stats">
        <div className="stat">
          <b>{facts.length}</b>
          {facts.length === 1 ? 'memory' : 'memories'}
        </div>
        <div className="stat">
          <b>{privateCount}</b>
          marked private
        </div>
        <div className="stat">
          <b>{usage ? money(usage.monthSpendUsd) : '…'}</b>
          of {usage ? `$${usage.budgetUsd}` : '…'} this month
          <div className="meter">
            <i style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      {usage && usage.provider === null && (
        <p className="banner">No model is connected yet. Add ANTHROPIC_API_KEY to .env and restart the server; until then I can keep memories you type here but cannot reply.</p>
      )}
      {usage?.provider === 'mock' && <p className="banner">Running on the mock model: replies are canned test text, not a real model.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <h2>What I know</h2>
      <input className="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memory: a person, a project, a word…" aria-label="Search memory" />
      <div className="chips">
        {(['all', 'normal', 'private'] as const).map((f) => (
          <button key={f} className={`chip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
            {f[0]!.toUpperCase() + f.slice(1)}
          </button>
        ))}
        <span className="hint">
          {shown.length} shown · select a memory to change it
        </span>
      </div>

      <form className="addrow" onSubmit={add}>
        <input name="text" placeholder="Tell me something to remember…" aria-label="New memory" maxLength={1000} />
        <input name="subject" placeholder="About (You)" aria-label="Who or what it is about" maxLength={80} className="narrow" />
        <label className="inline">
          <input type="checkbox" name="private" /> private
        </label>
        <button className="chip gold">Add</button>
      </form>

      {deleted && (
        <div className="undo">
          <span>Deleted “{deleted.text}”</span>
          <button
            className="chip"
            onClick={() =>
              void act(async () => {
                await api.restoreFact(deleted.id);
                setDeleted(null);
              })
            }
          >
            Undo
          </button>
        </div>
      )}

      {shown.length === 0 && <p className="hint pad">{facts.length === 0 ? 'Nothing yet. Tell me things in Talk, or add one above.' : 'Nothing matches.'}</p>}
      <ul className="facts">
        {shown.map((fact) => {
          const open = openId === fact.id;
          const other: Sensitivity = fact.sensitivity === 'private' ? 'normal' : 'private';
          return (
            <li key={fact.id} className="fact">
              <button className="frow" onClick={() => setOpenId(open ? null : fact.id)} aria-expanded={open}>
                <span className="hint">{fact.subject} · </span>
                {fact.text} <span className={`tag ${fact.sensitivity}`}>{fact.sensitivity}</span>
                <div className="src">
                  {SOURCE[fact.source] ?? fact.source} · {when(fact.createdAt)}
                </div>
              </button>
              {open && (
                <form className="editor" onSubmit={(e) => save(e, fact)}>
                  <input name="text" defaultValue={fact.text} aria-label="Memory text" maxLength={1000} />
                  <div className="chips">
                    <button className="chip gold">Save</button>
                    <button type="button" className="chip" onClick={() => void act(() => api.updateFact(fact.id, { sensitivity: other }))}>
                      Make {other}
                    </button>
                    <button
                      type="button"
                      className="chip danger"
                      onClick={() =>
                        void act(async () => {
                          await api.deleteFact(fact.id);
                          setDeleted(fact);
                          setOpenId(null);
                        })
                      }
                    >
                      Delete
                    </button>
                  </div>
                  {fact.history.map((h) => (
                    <div key={h.id} className="src">
                      ↳ {h.change} · {when(h.createdAt)}
                      {h.previousText ? ` · was: ${h.previousText}` : ''}
                    </div>
                  ))}
                </form>
              )}
            </li>
          );
        })}
      </ul>

      <h2>What left your server</h2>
      <p className="hint">Every model call, newest first: what it was for, which model, and how many memories went with it.</p>
      {usage && usage.calls.length === 0 && <p className="hint pad">No model calls yet.</p>}
      <ul className="facts">
        {usage?.calls.map((c) => (
          <li key={c.id} className="fact">
            {PURPOSE[c.purpose] ?? c.purpose} → {c.model}
            {c.privateSent > 0 && <span className="tag private">{c.privateSent} private sent</span>}
            <div className="src">
              {when(c.createdAt)} · {c.factsSent} {c.factsSent === 1 ? 'memory' : 'memories'} · {c.inputTokens + c.outputTokens} tokens · {money(c.costUsd)}
            </div>
          </li>
        ))}
      </ul>

      <h2>Yours to take</h2>
      <div className="chips">
        <a className="chip" href={api.exportUrl()}>
          Export everything
        </a>
      </div>

      <h2>System</h2>
      <div className="src">
        Server {health ? (health.ok ? 'healthy' : 'unhealthy') : 'unknown'} · database {health?.db ? 'connected' : 'unknown'} · version {health?.version ?? '…'} · model{' '}
        {usage?.provider ?? 'not connected'}
      </div>
    </section>
  );
}
