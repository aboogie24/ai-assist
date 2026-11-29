'use client';

import type { Atlas as AtlasData, AtlasNode, EntityDetail, EntityKind } from '@ai-assist/core';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorText } from './api';

const W = 1000;
const H = 640;
const KINDS: EntityKind[] = ['person', 'project', 'topic', 'place', 'org'];
const LABEL: Record<EntityKind, string> = { person: 'People', project: 'Projects', topic: 'Topics', place: 'Places', org: 'Organisations' };
const size = (n: AtlasNode) => 9 + Math.min(22, Math.sqrt(n.factCount * 3 + n.itemCount) * 3.2);

/** A small force layout: connected things pull together, everything pushes apart, and it all leans toward the middle. */
function layout(data: AtlasData): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  const n = data.nodes.length;
  data.nodes.forEach((node, i) => {
    const angle = (i / Math.max(1, n)) * Math.PI * 2;
    const r = 120 + (i % 5) * 45;
    pos.set(node.id, { x: W / 2 + Math.cos(angle) * r * 1.4, y: H / 2 + Math.sin(angle) * r });
  });
  const k = Math.sqrt((W * H) / Math.max(1, n)) * 0.75;
  const edges = data.edges.filter((e) => pos.has(e.a) && pos.has(e.b));
  for (let step = 0; step < 260; step++) {
    const heat = 30 * (1 - step / 260) + 1;
    const move = new Map<string, { x: number; y: number }>(data.nodes.map((node) => [node.id, { x: 0, y: 0 }]));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = pos.get(data.nodes[i]!.id)!;
        const b = pos.get(data.nodes[j]!.id)!;
        const dx = a.x - b.x || 0.01;
        const dy = a.y - b.y || 0.01;
        const d2 = dx * dx + dy * dy;
        const f = (k * k) / d2;
        move.get(data.nodes[i]!.id)!.x += dx * f;
        move.get(data.nodes[i]!.id)!.y += dy * f;
        move.get(data.nodes[j]!.id)!.x -= dx * f;
        move.get(data.nodes[j]!.id)!.y -= dy * f;
      }
    }
    for (const e of edges) {
      const a = pos.get(e.a)!;
      const b = pos.get(e.b)!;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = ((d * d) / k / d) * Math.min(2, 0.6 + e.weight * 0.2);
      move.get(e.a)!.x -= dx * f;
      move.get(e.a)!.y -= dy * f;
      move.get(e.b)!.x += dx * f;
      move.get(e.b)!.y += dy * f;
    }
    for (const node of data.nodes) {
      const p = pos.get(node.id)!;
      const m = move.get(node.id)!;
      m.x += (W / 2 - p.x) * 0.06;
      m.y += (H / 2 - p.y) * 0.09;
      const len = Math.sqrt(m.x * m.x + m.y * m.y) || 1;
      p.x = Math.min(W - 70, Math.max(70, p.x + (m.x / len) * Math.min(len, heat)));
      p.y = Math.min(H - 40, Math.max(40, p.y + (m.y / len) * Math.min(len, heat)));
    }
  }
  return pos;
}

/** Atlas: the people, projects and topics in your memory as a map. Pick one to see what mentions it and talk about it. */
export function Atlas({ active, onTalk, onReview }: { active: boolean; onTalk: (entity: { id: string; name: string }) => void; onReview: () => void }) {
  const [data, setData] = useState<AtlasData | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [show, setShow] = useState<Set<EntityKind>>(new Set(KINDS));
  const [working, setWorking] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.atlas());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  useEffect(() => {
    setDetail(null);
    setConfirmHide(false);
    if (!picked) return;
    let live = true;
    api.entity(picked).then((d) => live && setDetail(d), (err) => live && setError(errorText(err)));
    return () => {
      live = false;
    };
  }, [picked]);

  const pos = useMemo(() => (data ? layout(data) : new Map<string, { x: number; y: number }>()), [data]);
  const visible = useMemo(() => new Set((data?.nodes ?? []).filter((n) => show.has(n.kind)).map((n) => n.id)), [data, show]);
  const near = useMemo(() => {
    const out = new Set<string>();
    if (picked) for (const e of data?.edges ?? []) if (e.a === picked || e.b === picked) out.add(e.a === picked ? e.b : e.a);
    return out;
  }, [data, picked]);

  async function rebuild() {
    setWorking(true);
    setError(null);
    try {
      setData(await api.rebuildAtlas());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  async function change(patch: Parameters<typeof api.updateEntity>[1]) {
    if (!picked) return;
    setError(null);
    try {
      await api.updateEntity(picked, patch);
      if (patch.hidden) setPicked(null);
      else setDetail(await api.entity(picked));
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
    if (name && name !== detail?.node.name) void change({ name });
  }

  const empty = data && data.nodes.length === 0;

  return (
    <section className="atlas">
      <div className="atlas-head">
        <div>
          <h1>Atlas</h1>
          <p className="hint">
            The people, projects and topics in what you have told me and what I can read. The map is drawn on your server; private notes and mail are linked here without being sent anywhere.
          </p>
        </div>
        <div className="chips">
          {KINDS.map((k) => (
            <button
              key={k}
              className={`chip kind-${k} ${show.has(k) ? 'on' : ''}`}
              aria-pressed={show.has(k)}
              onClick={() => setShow((s) => {
                const next = new Set(s);
                if (next.has(k)) next.delete(k);
                else next.add(k);
                return next;
              })}
            >
              {LABEL[k]}
            </button>
          ))}
          <button className="chip" disabled={working} onClick={() => void rebuild()} title="Asks the model to find people, projects and topics in your normal memories and the titles of normal items. Private ones are never sent.">
            {working ? 'Looking…' : 'Look for more'}
          </button>
          <button className="chip gold" onClick={onReview}>
            Review my week
          </button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {empty && (
        <p className="hint pad">
          Nothing on the map yet. It fills in as you tell me about the people and projects in your life, and from connected sources. “Look for more” asks the model to find them in what is already here.
        </p>
      )}

      <div className="atlas-body">
        <svg className="atlas-map" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Map of people, projects and topics" onClick={() => setPicked(null)}>
          {data?.edges
            .filter((e) => visible.has(e.a) && visible.has(e.b))
            .map((e) => {
              const a = pos.get(e.a)!;
              const b = pos.get(e.b)!;
              const lit = picked && (e.a === picked || e.b === picked);
              return <line key={`${e.a}-${e.b}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`edge${lit ? ' lit' : ''}${picked && !lit ? ' dim' : ''}`} strokeWidth={Math.min(5, 0.8 + e.weight * 0.6)} />;
            })}
          {data?.nodes
            .filter((n) => visible.has(n.id))
            .map((n) => {
              const p = pos.get(n.id)!;
              const r = size(n);
              const dim = picked && picked !== n.id && !near.has(n.id);
              return (
                <g
                  key={n.id}
                  className={`node kind-${n.kind}${picked === n.id ? ' picked' : ''}${dim ? ' dim' : ''}`}
                  transform={`translate(${p.x} ${p.y})`}
                  tabIndex={0}
                  role="button"
                  aria-label={`${n.name}, ${n.kind}, ${n.factCount} memories, ${n.itemCount} items`}
                  aria-pressed={picked === n.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPicked(n.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setPicked(n.id);
                    }
                  }}
                >
                  <circle r={r} />
                  <text y={r + 15} textAnchor="middle">
                    {n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name}
                  </text>
                </g>
              );
            })}
        </svg>

        {picked && (
          <aside className="atlas-side" aria-live="polite">
            {!detail ? (
              <p className="hint">…</p>
            ) : (
              <>
                <form onSubmit={rename} className="atlas-name">
                  <input name="name" key={detail.node.id + detail.node.name} defaultValue={detail.node.name} aria-label="Name" maxLength={60} />
                  <select value={detail.node.kind} onChange={(e) => void change({ kind: e.target.value as EntityKind })} aria-label="Kind">
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </form>
                {detail.aliases.length > 0 && <p className="src">Also matched as: {detail.aliases.join(', ')}</p>}
                <div className="chips">
                  <button className="chip gold" onClick={() => onTalk({ id: detail.node.id, name: detail.node.name })}>
                    Talk about this
                  </button>
                  {confirmHide ? (
                    <button className="chip danger" onClick={() => void change({ hidden: true })}>
                      Yes, take it off the map
                    </button>
                  ) : (
                    <button className="chip" onClick={() => setConfirmHide(true)}>
                      Take off the map
                    </button>
                  )}
                </div>

                {detail.related.length > 0 && (
                  <>
                    <h2>Connected to</h2>
                    <div className="chips">
                      {detail.related.map((r) => (
                        <button key={r.id} className={`chip kind-${r.kind} on`} onClick={() => setPicked(r.id)}>
                          {r.name}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <h2>What you told me ({detail.facts.length})</h2>
                {detail.facts.length === 0 && <p className="hint">Nothing in memory names this yet.</p>}
                <ul className="facts">
                  {detail.facts.map((f) => (
                    <li key={f.id} className="fact">
                      {f.subject !== 'You' && <span className="hint">{f.subject} · </span>}
                      {f.text} {f.sensitivity === 'private' && <span className="tag private">private</span>}
                    </li>
                  ))}
                </ul>

                <h2>From your sources ({detail.node.itemCount})</h2>
                {detail.items.length === 0 && <p className="hint">No connected note, card, event or email mentions this.</p>}
                <ul className="facts">
                  {detail.items.map((it) => (
                    <li key={it.id} className="fact">
                      <span className="hint">
                        {it.source} · {it.place} ·{' '}
                      </span>
                      {it.url ? (
                        <a href={it.url} target="_blank" rel="noreferrer noopener">
                          {it.title}
                        </a>
                      ) : (
                        it.title
                      )}{' '}
                      {it.sensitivity === 'private' && <span className="tag private">private</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
