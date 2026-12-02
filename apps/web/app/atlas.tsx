'use client';

import { atlasNodeSize, layoutAtlas, ME_ID, type Atlas as AtlasData, type EntityDetail, type EntityKind } from '@ai-assist/core';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorText } from './api';
import { InferenceLine } from './inferences';

const W = 1000;
const H = 640;
const KINDS: EntityKind[] = ['person', 'project', 'topic', 'place', 'org'];
const LABEL: Record<EntityKind, string> = { person: 'People', project: 'Projects', topic: 'Topics', place: 'Places', org: 'Organisations' };
const size = atlasNodeSize;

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

  const pos = useMemo(() => (data ? layoutAtlas(data, W, H) : new Map<string, { x: number; y: number }>()), [data]);
  const visible = useMemo(() => new Set((data?.nodes ?? []).filter((n) => n.me || show.has(n.kind)).map((n) => n.id)), [data, show]);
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
              return <line key={`${e.a}-${e.b}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`edge${e.source ? ' source' : ''}${lit ? ' lit' : ''}${picked && !lit ? ' dim' : ''}`} strokeWidth={Math.min(5, 0.8 + e.weight * 0.6)} />;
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
                  className={`node ${n.me ? 'me' : `kind-${n.kind}`}${picked === n.id ? ' picked' : ''}${dim ? ' dim' : ''}`}
                  transform={`translate(${p.x} ${p.y})`}
                  tabIndex={0}
                  role="button"
                  aria-label={n.me ? `You, ${n.factCount} memories about you` : `${n.name}, ${n.kind}, ${n.factCount} memories, ${n.itemCount} items`}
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
                {detail.node.me ? (
                  <>
                    <h2 className="atlas-me">Me</h2>
                    <p className="hint">You, in the middle of your map. Solid lines go to the people, projects and topics in what you have told me. Dashed lines go to ones I only found in your notes, cards, calendar or mail.</p>
                  </>
                ) : (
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
                )}
                {detail.aliases.length > 0 && <p className="src">Also matched as: {detail.aliases.join(', ')}</p>}
                <div className="chips">
                  <button className="chip gold" onClick={() => onTalk({ id: detail.node.id, name: detail.node.name })}>
                    Talk about this
                  </button>
                  {detail.node.me ? null : (
                    <button className={`chip ${detail.node.alwaysAllow ? 'on' : ''}`} aria-pressed={Boolean(detail.node.alwaysAllow)} onClick={() => void change({ alwaysAllow: !detail.node.alwaysAllow })}>
                      {detail.node.alwaysAllow ? 'Private always allowed · stop' : 'Always allow private'}
                    </button>
                  )}
                  {detail.node.me ? null : confirmHide ? (
                    <button className="chip danger" onClick={() => void change({ hidden: true })}>
                      Yes, take it off the map
                    </button>
                  ) : (
                    <button className="chip" onClick={() => setConfirmHide(true)}>
                      Take off the map
                    </button>
                  )}
                </div>

                {detail.node.alwaysAllow && <p className="hint">Private memories and notes that name {detail.node.name} are used whenever they are relevant, without asking you first. Never in a reply that reads the web, or one I write on my own.</p>}

                {detail.related.length > 0 && (
                  <>
                    <h2>Connected to</h2>
                    <div className="chips">
                      {detail.related.map((r) => (
                        <button key={r.id} className={`chip ${r.id === ME_ID ? 'gold' : `kind-${r.kind} on`}`} onClick={() => setPicked(r.id)}>
                          {r.name}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <h2>{detail.node.me ? 'What you told me about you' : 'What you told me'} ({detail.node.factCount})</h2>
                {detail.facts.length === 0 && <p className="hint">Nothing in memory names this yet.</p>}
                <ul className="facts">
                  {detail.facts.map((f) => (
                    <li key={f.id} className="fact">
                      {f.subject !== 'You' && <span className="hint">{f.subject} · </span>}
                      {f.text} {f.sensitivity === 'private' && <span className="tag private">private</span>}
                    </li>
                  ))}
                </ul>

                {detail.inferred.length > 0 && (
                  <>
                    <h2>Worked out ({detail.inferred.length})</h2>
                    <ul className="facts">
                      {detail.inferred.map((i) => (
                        <InferenceLine key={i.key} item={i} />
                      ))}
                    </ul>
                  </>
                )}

                {!detail.node.me && <h2>From your sources ({detail.node.itemCount})</h2>}
                {!detail.node.me && detail.items.length === 0 && <p className="hint">No connected note, card, event or email mentions this.</p>}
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
