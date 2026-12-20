'use client';

import { atlasAgo, atlasFixed, atlasNodeSize, atlasQuiet, atlasWithin, entityReviewAsk, focusAtlas, layoutAtlas, ME_ID, relaxAtlas, searchAtlas, sortAtlas, type Atlas as AtlasData, type AtlasOrder, type AtlasSince, type Connection, type EntityDetail, type EntityKind } from '@ai-assist/core';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { api, errorText } from './api';
import { InferenceLine } from './inferences';

const W = 1000;
const H = 640;
const KINDS: EntityKind[] = ['person', 'project', 'topic', 'place', 'org'];
const LABEL: Record<EntityKind, string> = { person: 'People', project: 'Projects', topic: 'Topics', place: 'Places', org: 'Organisations' };
const size = atlasNodeSize;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 6;
const WHOLE = { k: 1, x: 0, y: 0 };
const SINCE: [AtlasSince, string][] = [['any', 'Any time'], ['month', 'This month'], ['week', 'This week']];
const ORDER: [AtlasOrder, string][] = [['recent', 'Newest'], ['most', 'Most said'], ['name', 'Name']];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Atlas: the people, projects and topics in your memory as a map. Pick one to see what mentions it and talk about it. */
export function Atlas({ active, onTalk, onAsk, onReview }: { active: boolean; onTalk: (entity: { id: string; name: string }) => void; onAsk: (entity: { id: string; name: string }, text: string) => void; onReview: () => void }) {
  const [data, setData] = useState<AtlasData | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [show, setShow] = useState<Set<EntityKind>>(new Set(KINDS));
  const [working, setWorking] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** Only the picked place and what is joined to it, laid out afresh with room to read. */
  const [focus, setFocus] = useState(false);
  /** The map is scaled by k about its top-left corner, then moved by (x, y), in the map's own units. */
  const [view, setView] = useState(WHOLE);
  const [showDupes, setShowDupes] = useState(false);
  const [merging, setMerging] = useState(false);
  /** The other end of the connection being explained. */
  const [why, setWhy] = useState<string | null>(null);
  const [conn, setConn] = useState<Connection | null>(null);
  /** Show only what came up lately. */
  const [since, setSince] = useState<AtlasSince>('any');
  /** The same entries as a list instead of a map. */
  const [listing, setListing] = useState(false);
  const [order, setOrder] = useState<AtlasOrder>('recent');
  const [saving, setSaving] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
  /** A drag that ended on the background is not a click to close the panel. */
  const dragged = useRef(false);
  /** Where everything is drawn right now: it glides toward the layout, and follows a circle being dragged. */
  const live = useRef(new Map<string, { x: number; y: number }>());
  /** The circle under the pointer, and what must not move while it is dragged. */
  const held = useRef<{ id: string; pointer: number; px: number; py: number; moved: boolean; fixed: Set<string> } | null>(null);
  const [, redraw] = useState(0);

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
    setMerging(false);
    setWhy(null);
    if (!picked) {
      setFocus(false);
      return;
    }
    let live = true;
    api.entity(picked).then((d) => live && setDetail(d), (err) => live && setError(errorText(err)));
    return () => {
      live = false;
    };
  }, [picked]);

  useEffect(() => {
    setConn(null);
    if (!picked || !why) return;
    let live = true;
    api.connection(picked, why).then((c) => live && setConn(c), (err) => live && setError(errorText(err)));
    return () => {
      live = false;
    };
  }, [picked, why]);

  const map = useMemo(() => (data && focus && picked && data.nodes.some((n) => n.id === picked) ? focusAtlas(data, picked) : data), [data, focus, picked]);
  const centre = focus && picked ? picked : undefined;
  const pos = useMemo(() => (map ? layoutAtlas(map, W, H, centre) : new Map<string, { x: number; y: number }>()), [map, centre]);
  // "Now" is taken when the map arrives, so the picture does not change under the pointer.
  const now = useMemo(() => new Date(), [data]);
  const visible = useMemo(() => new Set((map?.nodes ?? []).filter((n) => n.me || n.id === picked || (show.has(n.kind) && atlasWithin(n, since, now))).map((n) => n.id)), [map, show, picked, since, now]);
  const listed = useMemo(() => sortAtlas((data?.nodes ?? []).filter((n) => show.has(n.kind) && atlasWithin(n, since, now)), order), [data, show, since, now, order]);
  const near = useMemo(() => {
    const out = new Set<string>();
    if (picked) for (const e of data?.edges ?? []) if (e.a === picked || e.b === picked) out.add(e.a === picked ? e.b : e.a);
    return out;
  }, [data, picked]);
  const names = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const found = useMemo(() => searchAtlas((data?.nodes ?? []).filter((n) => !n.me), query), [data, query]);
  const dupes = useMemo(() => (data?.duplicates ?? []).filter((d) => names.has(d.a) && names.has(d.b)), [data, names]);
  // A crowded map names only the bigger circles until you zoom in; what is picked and its neighbours are always named.
  const crowded = visible.size > 40;

  // The map is alive: each frame everything eases toward where the layout wants it, and while a circle is being
  // dragged the layout keeps running around it, so what it is joined to is pulled along.
  useEffect(() => {
    if (!active || !map) return;
    let frame = 0;
    const tick = () => {
      const now = live.current;
      let changed = false;
      for (const id of now.keys()) if (!pos.has(id)) now.delete(id);
      for (const [id, to] of pos) {
        if (!now.has(id)) {
          now.set(id, { ...to });
          changed = true;
        }
      }
      const h = held.current;
      if (h?.moved) {
        relaxAtlas(map, now, W, H, h.fixed, 5);
        changed = true;
      } else {
        for (const [id, to] of pos) {
          const p = now.get(id)!;
          const dx = to.x - p.x;
          const dy = to.y - p.y;
          if (Math.abs(dx) + Math.abs(dy) < 0.4) continue;
          p.x += dx * 0.18;
          p.y += dy * 0.18;
          changed = true;
        }
      }
      if (changed) redraw((n) => n + 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, map, pos]);
  const at = (id: string) => live.current.get(id) ?? pos.get(id)!;

  // A focused map always starts whole; leaving focus goes back to the whole map too.
  useEffect(() => setView(WHOLE), [focus, focus ? picked : null]);

  /** Brings one place to the middle, close enough to read what is around it. */
  const centreOn = useCallback((id: string) => {
    const p = data ? layoutAtlas(data, W, H).get(id) : undefined;
    if (!p) return;
    setView((v) => {
      const k = Math.max(v.k, 2);
      return { k, x: W / 2 - p.x * k, y: H / 2 - p.y * k };
    });
  }, [data]);

  function open(id: string) {
    const node = names.get(id);
    if (node && !node.me) setShow((s) => (s.has(node.kind) ? s : new Set([...s, node.kind])));
    setQuery('');
    setPicked(id);
    if (!focus) centreOn(id);
  }

  /** A point on the screen, in the map's own units. */
  const toMap = (clientX: number, clientY: number) => {
    const m = svg.current?.getScreenCTM();
    if (!m) return { x: W / 2, y: H / 2 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };

  const zoomAt = useCallback((factor: number, at = { x: W / 2, y: H / 2 }) => {
    setView((v) => {
      const k = clamp(v.k * factor, MIN_ZOOM, MAX_ZOOM);
      return { k, x: at.x - ((at.x - v.x) * k) / v.k, y: at.y - ((at.y - v.y) * k) / v.k };
    });
  }, []);

  // The wheel zooms about the pointer. Attached by hand: React's own wheel listener cannot stop the page scrolling.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), toMap(e.clientX, e.clientY));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.button !== 0) return;
    const p = toMap(e.clientX, e.clientY);
    drag.current = { id: e.pointerId, px: p.x, py: p.y, x: view.x, y: view.y, moved: false };
    dragged.current = false;
  }
  /** Picks up a circle. On a focused map nothing is moved: that picture is laid out for one entry, not kept. */
  function onNodeDown(e: ReactPointerEvent<SVGGElement>, id: string, me: boolean) {
    if (e.button !== 0) return;
    // Starting on a circle never moves the whole map.
    e.stopPropagation();
    dragged.current = false;
    if (focus || me || !map) return;
    const p = toMap(e.clientX, e.clientY);
    const fixed = atlasFixed(map, W, H, undefined, new Map(live.current));
    fixed.add(id);
    held.current = { id, pointer: e.pointerId, px: p.x, py: p.y, moved: false, fixed };
  }

  /** Keeps a circle where it was dropped, here and on the server, so it is there on every device. */
  async function pinAt(id: string, x: number, y: number) {
    const pin = { x: clamp(x / W, 0.04, 0.96), y: clamp(y / H, 0.06, 0.94) };
    setData((d) => (d ? { ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, pin } : n)) } : d));
    try {
      await api.updateEntity(id, { pin });
    } catch (err) {
      setError(errorText(err));
      await load();
    }
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const h = held.current;
    if (h && h.pointer === e.pointerId) {
      const p = toMap(e.clientX, e.clientY);
      if (!h.moved && Math.abs(p.x - h.px) + Math.abs(p.y - h.py) < 6) return;
      if (!h.moved) e.currentTarget.setPointerCapture(e.pointerId);
      h.moved = true;
      dragged.current = true;
      live.current.set(h.id, { x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k });
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = toMap(e.clientX, e.clientY);
    if (!d.moved && Math.abs(p.x - d.px) + Math.abs(p.y - d.py) < 6) return;
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
    d.moved = true;
    dragged.current = true;
    setView((v) => ({ ...v, x: d.x + p.x - d.px, y: d.y + p.y - d.py }));
  }
  function onPointerUp() {
    const h = held.current;
    held.current = null;
    drag.current = null;
    const p = h?.moved ? live.current.get(h.id) : undefined;
    if (h && p) void pinAt(h.id, p.x, p.y);
  }

  async function merge(id: string, into: string) {
    setError(null);
    try {
      await api.mergeEntity(id, into);
      setMerging(false);
      if (picked === id) setPicked(into);
      else if (picked === into) setDetail(await api.entity(into));
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function apart(a: string, b: string) {
    setError(null);
    try {
      await api.keepApart(a, b);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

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

  /** Adds a memory about what is picked, then re-reads the map so it shows at once. */
  async function remember(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const text = String(new FormData(form).get('text') ?? '').trim();
    if (!text || !picked || !detail) return;
    setSaving(true);
    setError(null);
    try {
      await api.addFact({ text, subject: detail.node.me ? undefined : detail.node.name });
      form.reset();
      setDetail(await api.entity(picked, true));
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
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
<details className="atlas-about">
            <summary>About this map</summary>
            <p className="hint">
              The people, projects and topics in what you have told me and what I can read. The map is drawn on your server; private notes and mail are linked here without being sent anywhere. Drag a circle to move it; it stays where you put it. What has not come up in three months is drawn faded.
            </p>
          </details>
        </div>
        <div className="chips">
          <div className="atlas-search">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && found[0]) open(found[0].id);
                if (e.key === 'Escape') setQuery('');
              }}
              placeholder="Find on the map"
              aria-label="Find a person, project or topic on the map"
            />
            {query.trim() && (
              <ul className="atlas-found" role="listbox" aria-label="Matches">
                {found.length === 0 && <li className="hint">Nothing on the map by that name.</li>}
                {found.map((n) => (
                  <li key={n.id}>
                    <button role="option" aria-selected={false} onClick={() => open(n.id)}>
                      <span className={`dot kind-${n.kind}`} aria-hidden />
                      {n.name}
                      <span className="hint"> · {n.kind}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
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
          <label className="atlas-since">
            <select value={since} onChange={(e) => setSince(e.target.value as AtlasSince)} aria-label="Show what came up">
              {SINCE.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className={`chip ${listing ? 'on' : ''}`} aria-pressed={listing} onClick={() => setListing((v) => !v)} title="The same entries as a list you can sort">
            {listing ? 'List · show map' : 'List'}
          </button>
          <button className="chip" disabled={working} onClick={() => void rebuild()} title="Asks the model to find people, projects and topics in your normal memories and the titles of normal items. Private ones are never sent.">
            {working ? 'Looking…' : 'Look for more'}
          </button>
          <button className="chip gold" onClick={onReview}>
            Review my week
          </button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {dupes.length > 0 && (
        <div className="atlas-dupes">
          <button className="chip" aria-expanded={showDupes} onClick={() => setShowDupes((v) => !v)}>
            {dupes.length === 1 ? '1 possible duplicate' : `${dupes.length} possible duplicates`} {showDupes ? '▴' : '▾'}
          </button>
          {showDupes && (
            <ul>
              <li className="hint">Merging keeps one name; everything that mentions either then counts for it. No memory is changed, and nothing is merged unless you say so.</li>
              {dupes.map((d) => {
                const a = names.get(d.a)!;
                const b = names.get(d.b)!;
                // Offer the fuller name first; between two as full, the one more is said about.
                const words = (n: { name: string }) => n.name.trim().split(/\s+/).length;
                const mentions = (n: { factCount: number; itemCount: number }) => n.factCount * 3 + n.itemCount;
                const [first, second] = words(b) > words(a) || (words(b) === words(a) && mentions(b) > mentions(a)) ? [b, a] : [a, b];
                return (
                  <li key={`${d.a}-${d.b}`}>
                    <span>
                      <button className="link" onClick={() => open(a.id)}>{a.name}</button> and <button className="link" onClick={() => open(b.id)}>{b.name}</button>
                      <span className="hint"> · {d.reason}</span>
                    </span>
                    <span className="chips">
                      <button className="chip gold" onClick={() => void merge(second.id, first.id)}>Same: keep “{first.name}”</button>
                      <button className="chip" onClick={() => void merge(first.id, second.id)}>Same: keep “{second.name}”</button>
                      <button className="chip" onClick={() => void apart(a.id, b.id)}>Different</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {empty && (
        <p className="hint pad">
          Nothing on the map yet. It fills in as you tell me about the people and projects in your life, and from connected sources. “Look for more” asks the model to find them in what is already here.
        </p>
      )}

      <div className="atlas-body">
        {listing && (
          <div className="atlas-list">
            <div className="chips">
              <span className="hint">{listed.length === 1 ? '1 entry' : `${listed.length} entries`} · sort by</span>
              {ORDER.map(([k, label]) => (
                <button key={k} className={`chip ${order === k ? 'on' : ''}`} aria-pressed={order === k} onClick={() => setOrder(k)}>
                  {label}
                </button>
              ))}
            </div>
            {listed.length === 0 ? (
              <p className="hint pad">Nothing matches. Try “Any time”, or turn a kind back on.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Kind</th>
                    <th scope="col" className="num">Memories</th>
                    <th scope="col" className="num">Items</th>
                    <th scope="col">Last came up</th>
                  </tr>
                </thead>
                <tbody>
                  {listed.map((n) => (
                    <tr key={n.id} className={`${picked === n.id ? 'picked' : ''}${atlasQuiet(n, now) ? ' quiet' : ''}`}>
                      <th scope="row">
                        <button className="link" onClick={() => setPicked(n.id)}>
                          <span className={`dot kind-${n.kind}`} aria-hidden />
                          {n.name}
                        </button>
                      </th>
                      <td>{n.kind}</td>
                      <td className="num">{n.factCount}</td>
                      <td className="num">{n.itemCount}</td>
                      <td>{atlasAgo(n, now) || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        <div className="atlas-frame" hidden={listing}>
        <svg
          ref={svg}
          className="atlas-map"
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label="Map of people, projects and topics. Scroll to zoom, drag to move."
          style={{ ['--k' as string]: view.k }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClick={() => {
            if (!dragged.current) setPicked(null);
            dragged.current = false;
          }}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {map?.edges
            .filter((e) => visible.has(e.a) && visible.has(e.b))
            .map((e) => {
              const a = at(e.a);
              const b = at(e.b);
              const lit = picked && (e.a === picked || e.b === picked);
              const other = e.a === picked ? e.b : e.a;
              return (
                <g key={`${e.a}-${e.b}`}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`edge${e.source ? ' source' : ''}${lit ? ' lit' : ''}${picked && !lit ? ' dim' : ''}${lit && why === other ? ' why' : ''}`} strokeWidth={Math.min(5, 0.8 + e.weight * 0.6)} />
                  {/* A line from what is picked can be clicked to ask why it is there; a wide unseen line makes it easy to hit. */}
                  {lit && (
                    <line
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      className="edge-hit"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (!dragged.current) setWhy(other);
                        dragged.current = false;
                      }}
                    >
                      <title>Why are these connected?</title>
                    </line>
                  )}
                </g>
              );
            })}
          {map?.nodes
            .filter((n) => visible.has(n.id))
            .map((n) => {
              const p = at(n.id);
              const r = size(n);
              const dim = picked && picked !== n.id && !near.has(n.id);
              const named = !crowded || n.me || picked === n.id || (picked !== null && near.has(n.id)) || r * view.k >= 17;
              return (
                <g
                  key={n.id}
                  className={`node ${n.me ? 'me' : `kind-${n.kind}`}${picked === n.id ? ' picked' : ''}${dim ? ' dim' : ''}${n.pin && !focus ? ' pinned' : ''}${atlasQuiet(n, now) && picked !== n.id ? ' quiet' : ''}`}
                  onPointerDown={(e) => onNodeDown(e, n.id, Boolean(n.me))}
                  transform={`translate(${p.x} ${p.y})`}
                  tabIndex={0}
                  role="button"
                  aria-label={n.me ? `You, ${n.factCount} memories about you` : `${n.name}, ${n.kind}, ${n.factCount} memories, ${n.itemCount} items`}
                  aria-pressed={picked === n.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!dragged.current) setPicked(n.id);
                    dragged.current = false;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setPicked(n.id);
                    }
                  }}
                >
                  <circle r={r} />
                  {named ? (
                    <text y={r + 15 / view.k} textAnchor="middle">
                      {n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name}
                    </text>
                  ) : (
                    <title>{n.name}</title>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        <div className="atlas-zoom">
          <button className="chip" onClick={() => zoomAt(1.4)} aria-label="Zoom in">+</button>
          <button className="chip" onClick={() => zoomAt(1 / 1.4)} aria-label="Zoom out">−</button>
          <button className="chip" onClick={() => setView(WHOLE)} disabled={view.k === 1 && view.x === 0 && view.y === 0}>Whole map</button>
          {focus && <button className="chip on" onClick={() => setFocus(false)}>Showing only {names.get(picked ?? '')?.name ?? 'this'} · show all</button>}
        </div>
        </div>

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
                {(() => {
                  const node = names.get(detail.node.id);
                  const ago = node ? atlasAgo(node, now) : '';
                  return ago ? <p className="src">Last came up {ago}{node && atlasQuiet(node, now) ? ' · quiet for a while, so drawn faded' : ''}</p> : null;
                })()}
                <div className="chips">
                  <button className="chip gold" onClick={() => onTalk({ id: detail.node.id, name: detail.node.name })}>
                    Talk about this
                  </button>
                  {detail.node.me ? null : (
                    <button className="chip" onClick={() => onAsk({ id: detail.node.id, name: detail.node.name }, entityReviewAsk(detail.node.name))} title="Asks her where things stand with this: what is recent, what looks stuck, what to do next">
                      Review this
                    </button>
                  )}
                  <button className={`chip ${focus ? 'on' : ''}`} aria-pressed={focus} onClick={() => { setListing(false); setFocus((f) => !f); }} title="Show only this and what it is connected to">
                    {focus ? 'Focused · show all' : 'Focus'}
                  </button>
                  {names.get(detail.node.id)?.pin ? (
                    <button className="chip" onClick={() => void change({ pin: null })} title="Let the map place this again">
                      Moved by you · put back
                    </button>
                  ) : null}
                  {detail.node.me ? null : (
                    <button className={`chip ${merging ? 'on' : ''}`} aria-expanded={merging} onClick={() => setMerging((m) => !m)}>
                      Same as…
                    </button>
                  )}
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

                {merging && !detail.node.me && (
                  <form
                    className="atlas-merge"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const into = String(new FormData(e.currentTarget).get('into') ?? '');
                      if (into) void merge(detail.node.id, into);
                    }}
                  >
                    <p className="hint">If {detail.node.name} is the same as something else on the map, choose it. That one keeps its name and also answers to “{detail.node.name}”. No memory is changed. A standing allowance for private things is kept only if both had it.</p>
                    <select name="into" defaultValue="" aria-label={`${detail.node.name} is the same as`} required>
                      <option value="" disabled>
                        Choose…
                      </option>
                      {(data?.nodes ?? [])
                        .filter((n) => !n.me && n.id !== detail.node.id)
                        .sort((x, y) => Number(y.kind === detail.node.kind) - Number(x.kind === detail.node.kind) || x.name.localeCompare(y.name))
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name} ({n.kind})
                          </option>
                        ))}
                    </select>
                    <button className="chip gold">Merge</button>
                  </form>
                )}

                {detail.node.alwaysAllow && <p className="hint">Private memories and notes that name {detail.node.name} are used whenever they are relevant, without asking you first. Never in a reply that reads the web, or one I write on my own.</p>}

                {detail.upcoming.length > 0 && (
                  <>
                    <h2>Coming up ({detail.upcoming.length})</h2>
                    <ul className="facts">
                      {detail.upcoming.map((it) => (
                        <li key={it.id} className="fact">
                          <span className="hint">{it.dueAt ? when(it.dueAt) : ''} · {it.kind === 'event' ? it.source : `due · ${it.source}`} · </span>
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

                {detail.related.length > 0 && (
                  <>
                    <h2>Connected to</h2>
                    <p className="hint">Pick one to see why. Its name opens it.</p>
                    <div className="chips">
                      {detail.related.map((r) => (
                        <span key={r.id} className={`atlas-rel${why === r.id ? ' on' : ''}`}>
                          <button className={`chip ${r.id === ME_ID ? 'gold' : `kind-${r.kind} on`}`} onClick={() => setPicked(r.id)}>
                            {r.name}
                          </button>
                          <button className="chip" aria-pressed={why === r.id} aria-label={`Why ${r.name} is connected`} onClick={() => setWhy((w) => (w === r.id ? null : r.id))}>
                            {r.weight} {why === r.id ? '▴' : '▾'}
                          </button>
                        </span>
                      ))}
                    </div>
                    {why && (
                      <div className="atlas-why" aria-live="polite">
                        {!conn ? (
                          <p className="hint">…</p>
                        ) : (
                          <>
                            <p className="hint">
                              {conn.a.me || conn.b.me
                                ? `What joins you to ${conn.a.me ? conn.b.name : conn.a.name}: ${conn.factCount} ${conn.factCount === 1 ? 'memory names' : 'memories name'} them${conn.itemCount ? `, and ${conn.itemCount} of your notes, cards, events or emails` : ''}.`
                                : `${conn.a.name} and ${conn.b.name} appear together in ${conn.factCount} ${conn.factCount === 1 ? 'memory' : 'memories'} and ${conn.itemCount} ${conn.itemCount === 1 ? 'item' : 'items'}.`}
                            </p>
                            <ul className="facts">
                              {conn.facts.map((f) => (
                                <li key={f.id} className="fact">
                                  {f.subject !== 'You' && <span className="hint">{f.subject} · </span>}
                                  {f.text} {f.sensitivity === 'private' && <span className="tag private">private</span>}
                                </li>
                              ))}
                              {conn.items.map((it) => (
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
                      </div>
                    )}
                  </>
                )}

                <h2>{detail.node.me ? 'What you told me about you' : 'What you told me'} ({detail.node.factCount})</h2>
                <form className="atlas-add" onSubmit={(e) => void remember(e)}>
                  <input name="text" maxLength={1000} placeholder={detail.node.me ? 'Something to remember about you…' : `Something to remember about ${detail.node.name}…`} aria-label={detail.node.me ? 'Add a memory about you' : `Add a memory about ${detail.node.name}`} required />
                  <button className="chip gold" disabled={saving}>{saving ? 'Saving…' : 'Remember'}</button>
                </form>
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
