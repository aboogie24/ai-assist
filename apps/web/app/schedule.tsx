'use client';

import type { ScheduleItem, Task } from '@ai-assist/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { api, errorText } from './api';
import { TaskDialog, TasksPanel } from './tasks';

/*
 * The Schedule: time as a string you pull through.
 * Wide screens: the coming days run flat with their tags hanging off, then the string winds onto a spiral that
 * holds the weeks after, one turn a week. Narrow screens: one strand down the page, a turn a week, read like an agenda.
 * Time is counted in days since the start of today on this device's clock.
 */

const DAY = 86_400_000;
const TURN = Math.PI * 2;
/** How many days ahead the string reaches. */
const SPAN = 43;
/** Below this width the strand replaces the spiral. */
const NARROW = 640;

/** What is on the string: the owner's connected items, and the dated tasks from her own list. */
type Kind = ScheduleItem['kind'] | 'task';
/** Where the chosen view is remembered. */
const VIEW_KEY = 'nef_sched_view';
/** How many weeks ahead the columns can go: as far as the items that are loaded. */
const WEEKS = 6;
type Entry = { id: string; t: number; end: number | null; timed: boolean; kind: Kind; title: string; source: string; place: string; note: string; done: boolean; url: string | null; hidden: boolean };
type Cal = { midnight: Date; nowD: number; wd0: number };
type View = { w: number; h: number; head: number; sel: string | null; list: Entry[]; cal: Cal };

const KINDS: Partial<Record<Kind, [string, string]>> = { event: ['Calendar', 'var(--lapis)'], card: ['Trello card', 'var(--gold)'], task: ['Task', 'var(--ok)'] };
const kindOf = (k: Kind): [string, string] => KINDS[k] ?? ['Other', 'var(--muted)'];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const n1 = (v: number) => v.toFixed(1);
const dayDate = (cal: Cal, k: number) => new Date(cal.midnight.getFullYear(), cal.midnight.getMonth(), cal.midnight.getDate() + k);
const dateOf = (cal: Cal, t: number) => { const k = Math.floor(t); const d = dayDate(cal, k); d.setMinutes(Math.round((t - k) * 1440)); return d; };
const dayName = (cal: Cal, k: number) => dayDate(cal, k).toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase();
const dayNum = (cal: Cal, k: number) => { const d = dayDate(cal, k); return d.getDate() === 1 && k !== 0 ? `${d.toLocaleDateString(undefined, { month: 'short' })} 1` : String(d.getDate()); };
const fmtDay = (cal: Cal, t: number) => dayDate(cal, Math.floor(t)).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
function fmtTime(cal: Cal, e: Entry): string {
  if (!e.timed) return e.kind === 'event' ? 'all day' : 'due';
  const d = dateOf(cal, e.t), h = d.getHours(), m = d.getMinutes();
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'a' : 'p'}`;
}
function rel(cal: Cal, t: number): string {
  const days = Math.floor(t) - Math.floor(cal.nowD), hours = Math.round((t - cal.nowD) * 24);
  if (days === 0) return Math.abs(hours) < 1 ? 'now' : hours > 0 ? `in ${hours} h` : `${-hours} h ago`;
  return days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/** Where an item sits on the string: whole days from today plus how far through its own day it is, so a clock change does not shift it. */
function place(cal: Cal, it: Pick<ScheduleItem, 'day' | 'dueAt' | 'endAt'>): { t: number; end: number | null } {
  const dayOf = (d: Date) => Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - cal.midnight.getTime()) / DAY);
  const at = (d: Date) => dayOf(d) + (d.getHours() * 60 + d.getMinutes()) / 1440;
  if (it.day) {
    const [y, m, d] = it.day.split('-').map(Number);
    return { t: dayOf(new Date(y!, m! - 1, d!)) + 0.5, end: null };
  }
  return { t: at(new Date(it.dueAt)), end: it.endAt ? at(new Date(it.endAt)) : null };
}

const trunc = (s: string, chars: number) => (chars < 4 ? '' : s.length > chars ? `${s.slice(0, Math.max(1, Math.floor(chars) - 1)).trimEnd()}…` : s);
const pastFade = (d: number) => (d < 0 ? Math.max(0, 1 + d / 1.4) : 1);

function bead(v: View, e: Entry, x: number, y: number, r: number, op: number): string {
  const c = kindOf(e.kind)[1];
  const ring = v.sel === e.id ? `<circle cx="${n1(x)}" cy="${n1(y)}" r="${n1(r + 5)}" fill="none" stroke="var(--text)" stroke-width="1.5"/>` : '';
  const title = `<title>${esc(e.title)} · ${esc(fmtDay(v.cal, e.t))}</title>`;
  return `${ring}<circle cx="${n1(x)}" cy="${n1(y)}" r="${n1(r)}" fill="${e.done ? 'var(--bg)' : c}" stroke="${c}" stroke-width="${e.done ? 1.6 : 0}" opacity="${op.toFixed(2)}"/><circle data-id="${e.id}" cx="${n1(x)}" cy="${n1(y)}" r="${n1(Math.max(r, 12))}" fill="transparent">${title}</circle>`;
}
function label(v: View, e: Entry, x: number, y: number, anchor: 'start' | 'end', chars: number, op: number): string {
  const time = fmtTime(v.cal, e);
  const title = trunc(e.title, chars - time.length - 1);
  if (!title) return '';
  return `<text data-id="${e.id}" class="halo${v.sel === e.id ? ' picked' : ''}${e.done ? ' done' : ''}" x="${n1(x)}" y="${n1(y + 4)}" text-anchor="${anchor}" font-size="12.5" opacity="${op.toFixed(2)}"><tspan fill="${kindOf(e.kind)[1]}">${esc(time)}</tspan> ${esc(title)}</text>`;
}

/** Wide: the coming days pulled out flat, and the weeks after still wound on the spiral. */
function drawWide(v: View): string {
  const { w, h, head, cal } = v;
  const padL = 36, y0 = Math.min(120, Math.max(84, h * 0.15)), D = 5, T = 7;
  const R = Math.max(90, Math.min((h - y0 - 56) / 2, w * 0.21)), cx = w - R * 1.12 - 40, cy = y0 + R, x1 = cx - R * 0.95, W = x1 - padL;
  const norm = 1 - Math.exp(-D / T), w0 = (W * (1 - Math.exp(-1 / T))) / norm;
  // Nearer days get more room than later ones.
  const X = (d: number) => (d >= 0 ? padL + (W * (1 - Math.exp(-d / T))) / norm : padL + d * w0);
  const col = (k: number): [number, number] => [X(k - head), X(k + 1 - head)];
  // The string sags between the posts that stand at each midnight.
  const Y = (t: number) => { const k = Math.floor(t), u = t - k, [a, b] = col(k); return y0 + Math.min(30, (b - a) * 0.2) * 4 * u * (1 - u); };
  // The spiral turns as the string is pulled off it, so its outer end always meets the flat stretch.
  const aOf = (t: number) => -Math.PI / 2 + (TURN * (t - head - D)) / 7;
  const P = (t: number) => { const d = t - head - D, r = R * Math.exp(-d / 19.8), a = aOf(t); return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), r, d, a, s: r / R }; };
  let o = '<defs><radialGradient id="sched-hub" cx="35%" cy="30%"><stop offset="0" stop-color="#ffe2a6"/><stop offset=".3" stop-color="#dba94a"/><stop offset=".62" stop-color="#d2644a"/><stop offset="1" stop-color="#3a1730"/></radialGradient></defs>';
  let names = '', beads = '', pts = '', past = '';

  for (let k = Math.ceil(head + D), i = 0; i < 7; i++, k++) {
    const a = aOf(k), m = aOf(k + 0.5), rn = R * 1.08 + 14;
    o += `<line x1="${n1(cx + R * 0.13 * Math.cos(a))}" y1="${n1(cy + R * 0.13 * Math.sin(a))}" x2="${n1(cx + R * 1.03 * Math.cos(a))}" y2="${n1(cy + R * 1.03 * Math.sin(a))}" class="spoke"/>`;
    names += `<text class="halo day" x="${n1(cx + rn * Math.cos(m))}" y="${n1(cy + rn * Math.sin(m) + 4)}" text-anchor="middle">${esc(dayName(cal, k))}</text>`;
  }
  for (let t = head + D; t < head + SPAN; t += 0.5) {
    let q = '';
    for (let j = 0; j <= 6; j++) { const p = P(t + j / 12); q += `${n1(p.x)},${n1(p.y)} `; }
    const m = P(t + 0.25);
    o += `<polyline points="${q}" class="string" stroke-width="${(1 + 2.2 * m.s).toFixed(2)}" opacity="${(0.22 + 0.63 * m.s).toFixed(2)}"/>`;
  }
  for (let k = Math.ceil(head + D); k <= head + SPAN; k++) {
    const p = P(k), n = P(k + 0.5), q = 3 + 3 * p.s;
    o += `<line x1="${n1(cx + (p.r - q) * Math.cos(p.a))}" y1="${n1(cy + (p.r - q) * Math.sin(p.a))}" x2="${n1(cx + (p.r + q) * Math.cos(p.a))}" y2="${n1(cy + (p.r + q) * Math.sin(p.a))}" stroke="var(--text)" stroke-width="1" opacity="${(0.2 + 0.5 * p.s).toFixed(2)}"/>`;
    if (n.s > 0.22 && n.d < SPAN - D) {
      const ri = n.r - (9 + 8 * n.s);
      o += `<text x="${n1(cx + ri * Math.cos(n.a))}" y="${n1(cy + ri * Math.sin(n.a) + 4)}" text-anchor="middle" font-size="${n1(8 + 4.5 * n.s)}" fill="${k === 0 ? 'var(--gold)' : 'var(--muted)'}" opacity="${(0.4 + 0.6 * n.s).toFixed(2)}">${esc(dayNum(cal, k))}</text>`;
    }
  }

  for (let t = head - 0.7; t <= head + D + 0.001; t += 0.04) {
    const q = `${n1(X(t - head))},${n1(Y(t))} `;
    if (t <= head + 0.04) past += q;
    if (t >= head) pts += q;
  }
  o += `<polyline points="${past}" class="string" stroke-width="2" opacity=".3"/><polyline points="${pts}" class="string" stroke-width="3.2" opacity=".85"/>`;
  o += `<path d="M${n1(x1)},${n1(Y(head + D))} Q${n1(cx - (cx - x1) * 0.45)},${n1(y0)} ${n1(cx)},${n1(y0)}" class="string" stroke-width="3.2" opacity=".85"/>`;
  for (let k = Math.ceil(head - 0.7); k <= head + D; k++) {
    const [a, b] = col(k), f = pastFade((k - head) * 2), lo = Math.max(a, padL), room = Math.min(b, x1) - lo;
    o += `<line x1="${n1(a)}" y1="${n1(y0 - 24)}" x2="${n1(a)}" y2="${n1(y0 + 5)}" stroke="var(--text)" stroke-width="1" opacity="${(0.45 * f).toFixed(2)}"/><circle cx="${n1(a)}" cy="${n1(y0)}" r="2.5" fill="var(--text)" opacity="${(0.6 * f).toFixed(2)}"/>`;
    const txt = k === 0 && room > 44 ? 'TODAY' : room > 78 ? `${dayName(cal, k)} ${dayNum(cal, k)}` : room > 22 ? dayNum(cal, k).split(' ').pop()! : '';
    if (txt) o += `<text class="day${k === 0 ? ' today' : ''}" x="${n1(lo + room / 2)}" y="${n1(y0 - 34)}" text-anchor="middle">${esc(txt)}</text>`;
  }
  if (cal.nowD >= head - 0.7 && cal.nowD <= head + D) o += `<circle class="pulse" cx="${n1(X(cal.nowD - head))}" cy="${n1(Y(cal.nowD))}" r="12" fill="none" stroke="var(--gold)" stroke-width="1.5"/>`;

  // Tags hang off the flat stretch with their whole title. Working from the latest back, each one hangs below
  // every tag whose thread would otherwise cross its words, so they step down like a staircase.
  let later = 0;
  const flat: Entry[] = [];
  for (const e of v.list) {
    const d = e.t - head;
    if (d > D) {
      if (d <= SPAN) { later++; const p = P(e.t); beads += bead(v, e, p.x, p.y, 2.5 + 6 * p.s, 0.5 + 0.5 * p.s); }
    } else if (d >= -0.7) flat.push(e);
  }
  const placed: { bx: number; row: number }[] = [];
  const rows = Math.max(3, Math.floor((h - y0 - 62 - 40) / 22));
  flat.sort((p, q) => q.t - p.t).forEach((e) => {
    const bx = X(e.t - head), by = Y(e.t), c = kindOf(e.kind)[1], f = pastFade((e.t - head) * 2);
    const chars = Math.min(e.title.length + fmtTime(cal, e).length + 1, Math.floor((x1 - 14 - bx) / 6.6)), end = bx + 10 + Math.max(0, chars) * 6.6;
    const row = Math.min(rows, placed.reduce((m, q) => (q.bx < end + 6 ? Math.max(m, q.row + 1) : m), 0)), ry = y0 + 62 + row * 22;
    placed.push({ bx, row });
    // How long a timed event runs, drawn along the string.
    if (e.end !== null && e.end > e.t) {
      let q = '';
      for (let t = e.t; t <= Math.min(e.end, head + D) + 0.0001; t += 0.01) q += `${n1(X(t - head))},${n1(Y(t))} `;
      o += `<polyline points="${q}" fill="none" stroke="${c}" stroke-width="6" stroke-linecap="round" opacity="${(0.5 * f).toFixed(2)}"/>`;
    }
    o += `<line x1="${n1(bx)}" y1="${n1(by)}" x2="${n1(bx)}" y2="${n1(ry)}" stroke="${c}" stroke-width="1" opacity="${(0.4 * f).toFixed(2)}"/>`;
    beads += bead(v, e, bx, by, 6.5, f) + `<circle data-id="${e.id}" cx="${n1(bx)}" cy="${n1(ry)}" r="3" fill="${c}" opacity="${f.toFixed(2)}"/>`;
    o += label(v, e, bx + 8, ry, 'start', chars + 1, f);
  });
  o += `<text class="foot" x="${padL}" y="${n1(h - 14)}">${later ? `${later} more wound on the spiral. ` : ''}Each turn is a week; it reaches ${esc(fmtDay(cal, head + SPAN))}.</text>`;
  return `${o}${names}${beads}<circle data-act="now" cx="${n1(cx)}" cy="${n1(cy)}" r="${n1(R * 0.1)}" fill="url(#sched-hub)"><title>Back to now</title></circle>`;
}

/** Narrow: the weekly turn seen from the side, time running down the page. */
function drawNarrow(v: View): string {
  const { w, h, head, cal } = v;
  const ax = w / 2, A = Math.min(150, w * 0.16), pitch = 50, top = 44;
  const Y = (t: number) => top + (t - head) * pitch, th = (t: number) => (TURN * (cal.wd0 + t)) / 7, t1 = head + (h - top) / pitch + 0.4;
  const SX = (t: number) => ax + A * Math.sin(th(t));
  let back = '', front = '', o = '';
  for (let t = head - 1.2; t < t1; t += 0.25) {
    let pts = '';
    for (let j = 0; j <= 4; j++) { const u = t + j / 16; pts += `${n1(SX(u))},${n1(Y(u))} `; }
    const z = Math.cos(th(t + 0.125)), f = pastFade(t - head);
    const seg = `<polyline points="${pts}" class="string" stroke-width="${z > 0 ? 3 : 1.4}" opacity="${(f * (z > 0 ? 0.85 : 0.28)).toFixed(2)}"/>`;
    if (z > 0) front += seg; else back += seg;
  }
  for (let k = Math.ceil(head - 1.2); k < t1; k++) {
    const y = Y(k), f = pastFade(k - head + 0.5), monday = (((cal.wd0 + k) % 7) + 7) % 7 === 0;
    o += `<line x1="${n1(ax - A - 14)}" y1="${n1(y)}" x2="${n1(ax + A + 14)}" y2="${n1(y)}" stroke="var(--line)" stroke-width="1" opacity="${(f * (monday ? 1 : 0.55)).toFixed(2)}"/>`;
    o += `<text class="halo day${k === 0 ? ' today' : ''}" x="${n1(ax)}" y="${n1(y + pitch / 2 + 4)}" text-anchor="middle" opacity="${(f * 0.9).toFixed(2)}">${k === 0 ? 'TODAY' : esc(`${dayName(cal, k)} ${dayNum(cal, k)}`)}</text>`;
  }
  const yn = Y(cal.nowD);
  if (yn > top - 60 && yn < h) o += `<line class="pulse" x1="10" y1="${n1(yn)}" x2="${n1(w - 10)}" y2="${n1(yn)}" stroke="var(--gold)" stroke-width="1" stroke-dasharray="2 6"/><text x="12" y="${n1(yn - 6)}" font-size="10.5" fill="var(--gold)">now</text>`;
  type L = { e: Entry; x: number; y0: number; y: number; z: number };
  const right: L[] = [], left: L[] = [];
  const bs: { e: Entry; x: number; y: number; z: number }[] = [];
  v.list.forEach((e, i) => {
    if (e.t < head - 1.2 || e.t > t1) return;
    const s = Math.sin(th(e.t)), z = Math.cos(th(e.t)), x = ax + A * s, y = Y(e.t);
    bs.push({ e, x, y, z });
    if (e.end !== null && e.end > e.t) {
      let q = '';
      for (let t = e.t; t <= e.end + 0.0001; t += 0.01) q += `${n1(SX(t))},${n1(Y(t))} `;
      o += `<polyline points="${q}" fill="none" stroke="${kindOf(e.kind)[1]}" stroke-width="6" stroke-linecap="round" opacity="${(0.45 * pastFade(e.t - head)).toFixed(2)}"/>`;
    }
    if (e.t - head > -0.5) (Math.abs(s) < 0.12 ? i % 2 === 1 : s > 0) ? right.push({ e, x, y0: y, y, z }) : left.push({ e, x, y0: y, y, z });
  });
  for (const [side, ls] of [[1, right], [-1, left]] as const) {
    ls.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ls.length; i++) if (ls[i]!.y < ls[i - 1]!.y + 19) ls[i]!.y = ls[i - 1]!.y + 19;
    for (const l of ls) {
      const lx = ax + side * (A + 22), op = pastFade(l.e.t - head) * (0.62 + (0.38 * (l.z + 1)) / 2);
      o += `<polyline points="${n1(l.x)},${n1(l.y0)} ${n1(lx - side * 12)},${n1(l.y)} ${n1(lx - side * 5)},${n1(l.y)}" fill="none" stroke="${kindOf(l.e.kind)[1]}" stroke-width="1" opacity="${(op * 0.45).toFixed(2)}"/>`;
      o += label(v, l.e, lx, l.y, side > 0 ? 'start' : 'end', (side > 0 ? w - lx - 8 : lx - 8) / 6.5, op);
    }
  }
  bs.sort((a, b) => a.z - b.z);
  return back + o + front + bs.map((b) => bead(v, b.e, b.x, b.y, 4 + (b.z + 1) * 2.4, pastFade(b.e.t - head) * (0.6 + (0.4 * (b.z + 1)) / 2))).join('');
}

const clamp = (t: number) => Math.max(-1, Math.min(SPAN - 2, t));

export function Schedule({ active, onAsk }: { active: boolean; /** Put words in the Stream's message box and go there. */ onAsk: (text: string) => void }) {
  const [raw, setRaw] = useState<ScheduleItem[] | null>(null);
  const [cal, setCal] = useState<Cal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [show, setShow] = useState<Record<string, boolean>>({ event: true, card: true });
  const [hideDone, setHideDone] = useState(false);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [tasksBusy, setTasksBusy] = useState(false);
  // Open beside the drawing when there is room for both; on a small screen it covers the drawing, so it starts shut.
  const [panel, setPanel] = useState(false);
  const [editing, setEditing] = useState<Task | 'new' | null>(null);
  const [head, setHead] = useState(0);
  // The same items two ways: the string of days, or one week as seven columns.
  const [mode, setMode] = useState<'string' | 'week'>('string');
  // Which week the columns show, counted from this one.
  const [week, setWeek] = useState(0);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(VIEW_KEY) === 'week') setMode('week');
    } catch {
      // No storage: the string, as before.
    }
  }, []);
  const chooseMode = (next: 'string' | 'week') => {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Not remembered, and that is all.
    }
  };
  const [size, setSize] = useState({ w: 0, h: 0 });
  const svgRef = useRef<SVGSVGElement>(null);
  const target = useRef(0);
  const live = useRef(0);
  const raf = useRef(0);
  const drag = useRef<{ x: number; y: number; at: number; moved: boolean } | null>(null);
  const narrow = size.w > 0 && size.w < NARROW;

  const load = useCallback(() => {
    const now = new Date(), midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const next: Cal = { midnight, nowD: (now.getTime() - midnight.getTime()) / DAY, wd0: (midnight.getDay() + 6) % 7 };
    setError(null);
    api.schedule(new Date(midnight.getTime() - 2 * DAY), new Date(midnight.getTime() + (SPAN + 3) * DAY)).then(
      (list) => {
        setCal((old) => {
          // First load, or a new day since the last one: start from now. Otherwise stay where the owner was looking.
          if (!old || old.midnight.getTime() !== midnight.getTime()) { live.current = target.current = next.nowD; setHead(next.nowD); }
          return next;
        });
        setRaw(list);
      },
      (err) => setError(errorText(err)),
    );
    api.tasks().then((page) => { setTasks(page.tasks); setTasksError(null); }, (err) => setTasksError(errorText(err)));
  }, []);
  useEffect(() => {
    setPanel(window.matchMedia('(min-width: 900px)').matches);
  }, []);
  useEffect(() => {
    if (active) load();
  }, [active, load]);

  const all = useMemo<Entry[]>(() => {
    if (!raw || !cal) return [];
    const dated = (tasks ?? []).filter((t) => t.dueAt).map<Entry>((t) => {
      const d = new Date(t.dueAt!);
      // A day with no time sits at the middle of its day, like an all-day event.
      const day = t.allDay ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
      return { id: `task:${t.id}`, ...place(cal, { day, dueAt: t.dueAt!, endAt: null }), timed: !t.allDay, kind: 'task', title: t.text, source: 'Your task list', place: t.repeat === 'none' ? '' : `Repeats ${t.repeat}`, note: '', done: false, url: null, hidden: t.sensitivity === 'private' };
    });
    return [...raw.map<Entry>((it) => ({ id: it.id, ...place(cal, it), timed: !it.allDay, kind: it.kind, title: it.title, source: it.source, place: it.place, note: it.excerpt, done: it.done, url: it.url, hidden: it.sensitivity === 'private' })), ...dated];
  }, [raw, cal, tasks]);
  const list = useMemo(() => all.filter((e) => (show[e.kind] ?? true) && !(hideDone && e.done)).sort((a, b) => a.t - b.t), [all, show, hideDone]);
  const picked = sel ? all.find((e) => e.id === sel) ?? null : null;
  const pickedTask = picked?.kind === 'task' ? (tasks ?? []).find((t) => `task:${t.id}` === picked.id) ?? null : null;
  const finish = (t: Task) => {
    setTasksBusy(true);
    api.setTask(t.id, { state: 'done' }).then((page) => { setTasks(page.tasks); setTasksError(null); setSel((s) => (s === `task:${t.id}` && t.repeat === 'none' ? null : s)); }, (err) => setTasksError(errorText(err))).finally(() => setTasksBusy(false));
  };

  const go = useCallback((t: number) => {
    target.current = clamp(t);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      live.current = target.current;
      setHead(live.current);
      return;
    }
    const tick = () => {
      raf.current = 0;
      live.current += (target.current - live.current) * 0.2;
      if (Math.abs(target.current - live.current) < 0.002) live.current = target.current;
      setHead(live.current);
      if (live.current !== target.current) raf.current = requestAnimationFrame(tick);
    };
    if (!raf.current) raf.current = requestAnimationFrame(tick);
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const pick = useCallback(
    (id: string) => {
      const e = all.find((x) => x.id === id);
      if (!e) return;
      setSel(id);
      // Bring it to the front: just past now on the flat stretch, a little way down the strand.
      go(e.t - (narrow ? 1.2 : 0.35));
    },
    [all, go, narrow],
  );

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    // Turning the wheel pulls the string; it must not also scroll the page.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      go(target.current + (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * 0.006);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [go]);

  useLayoutEffect(() => {
    const el = svgRef.current;
    if (!el || !cal || size.w < 50 || size.h < 50) return;
    el.setAttribute('viewBox', `0 0 ${size.w} ${size.h}`);
    // Every piece of text from outside goes through esc() before it is put in the drawing.
    el.innerHTML = (narrow ? drawNarrow : drawWide)({ w: size.w, h: size.h, head, sel, list, cal });
  }, [cal, size, head, sel, list, narrow]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const fwd = e.key === 'ArrowDown' || e.key === 'j', backK = e.key === 'ArrowUp' || e.key === 'k';
      if (fwd || backK) {
        e.preventDefault();
        const cur = list.find((x) => x.id === sel)?.t ?? (fwd ? live.current - 0.001 : live.current + 0.001);
        const next = fwd ? list.find((x) => x.t > cur) : [...list].reverse().find((x) => x.t < cur);
        if (next) pick(next.id);
      } else if (e.key === 't' && cal) go(cal.nowD);
      else if (e.key === 'Escape') setSel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, list, sel, pick, go, cal]);

  function onDown(e: ReactPointerEvent<SVGSVGElement>) {
    drag.current = { x: e.clientX, y: e.clientY, at: target.current, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onMove(e: ReactPointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 5) d.moved = true;
    if (d.moved) go(d.at - (narrow ? dy / 50 : dx / 90));
  }
  function onUp(e: ReactPointerEvent<SVGSVGElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>('[data-id],[data-act]');
    if (hit?.dataset.id) pick(hit.dataset.id);
    else if (hit?.dataset.act === 'now' && cal) go(cal.nowD);
    else setSel(null);
  }

  const away = cal ? Math.abs(head - cal.nowD) > 0.08 : false;
  const whenText = (e: Entry) => (cal ? `${fmtDay(cal, e.t)}${e.timed ? `, ${clock(dateOf(cal, e.t))}${e.end !== null && e.end > e.t ? ` to ${clock(dateOf(cal, e.end))}` : ''}` : e.kind === 'event' ? ', all day' : ''}` : '');
  const kindsHere = [...new Set(all.map((e) => e.kind))];

  return (
    <div className="sched">
      <div className="sched-tools">
        {kindsHere.map((k) => (
          <button key={k} type="button" className={`chip${show[k] ?? true ? ' lit' : ''}`} aria-pressed={show[k] ?? true} onClick={() => setShow((s) => ({ ...s, [k]: !(s[k] ?? true) }))}>
            <i style={{ background: kindOf(k)[1] }} />
            {kindOf(k)[0]}
          </button>
        ))}
        {all.some((e) => e.done) && (
          <button type="button" className={`chip${hideDone ? ' lit' : ''}`} aria-pressed={hideDone} onClick={() => setHideDone((v) => !v)}>
            Hide done
          </button>
        )}
        <button type="button" className={`chip${panel ? ' lit' : ''}`} aria-pressed={panel} onClick={() => setPanel((v) => !v)}>
          Tasks{tasks?.length ? ` ${tasks.length}` : ''}
        </button>
        <span className="seg" role="group" aria-label="How the schedule is drawn">
          <button type="button" className={mode === 'string' ? 'on' : ''} aria-pressed={mode === 'string'} onClick={() => chooseMode('string')}>
            String
          </button>
          <button type="button" className={mode === 'week' ? 'on' : ''} aria-pressed={mode === 'week'} onClick={() => chooseMode('week')}>
            Week
          </button>
        </span>
        {cal && mode === 'week' && (
          <span className="sched-readout sched-weeknav">
            <button type="button" className="chip" disabled={week <= 0} onClick={() => setWeek((w) => w - 1)} aria-label="Previous week">
              ‹
            </button>
            <b>
              {dayDate(cal, week * 7 - cal.wd0).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – {dayDate(cal, week * 7 - cal.wd0 + 6).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </b>
            <button type="button" className="chip" disabled={week >= WEEKS - 1} onClick={() => setWeek((w) => w + 1)} aria-label="Next week">
              ›
            </button>
            {week !== 0 && (
              <button type="button" className="chip gold" onClick={() => setWeek(0)}>
                This week
              </button>
            )}
          </span>
        )}
        {cal && mode === 'string' && (
          <span className="sched-readout">
            Looking at <b>{fmtDay(cal, head)}</b> · {away ? rel(cal, head) : 'now'}
          </span>
        )}
        {cal && away && mode === 'string' && (
          <button type="button" className="chip gold" onClick={() => go(cal.nowD)}>
            Back to now
          </button>
        )}
      </div>
      <div className="sched-stage">
       <div className="sched-draw">
        {cal && mode === 'week' && (
          <div className="sched-week">
            {Array.from({ length: 7 }, (_, i) => week * 7 - cal.wd0 + i).map((k) => {
              const today = k === 0;
              const items = list.filter((e) => Math.floor(e.t) === k);
              return (
                <section key={k} className={`sched-day${today ? ' today' : ''}${k < 0 ? ' past' : ''}`}>
                  <h3>
                    {dayDate(cal, k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}
                    {today && ' · Today'}
                  </h3>
                  {items.length === 0 && <p className="hint">Nothing planned</p>}
                  {items.map((e) => (
                    <button key={e.id} type="button" className={`sched-item${sel === e.id ? ' on' : ''}${e.done ? ' done' : ''}`} aria-pressed={sel === e.id} onClick={() => setSel(sel === e.id ? null : e.id)}>
                      <span className="tm">
                        <i style={{ background: kindOf(e.kind)[1] }} />
                        {fmtTime(cal, e)}
                      </span>
                      <span>{e.title}</span>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        )}
        <svg style={mode !== 'string' ? { display: 'none' } : undefined} ref={svgRef} className="sched-svg" role="img" aria-label="Your schedule, drawn as a string of days. The same items are listed after it." onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)} />
        {error && (
          <div className="sched-note">
            <p className="error" role="alert">{error}</p>
            <button type="button" className="chip" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {!error && raw === null && <p className="sched-note hint">Reading your calendar and cards…</p>}
        {!error && raw !== null && all.length === 0 && <p className="sched-note hint">Nothing with a date in the next six weeks. Add a task with a day, or connect a calendar or Trello under Me → Connections, and it will appear here.</p>}
        {/* The same items as plain buttons, for a screen reader or the Tab key. */}
        {cal && mode === 'string' && (
          <ol className="sched-list">
            {list.filter((e) => e.t >= head - 0.5 && e.t < head + 14).map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => pick(e.id)}>
                  {whenText(e)}: {e.title}
                </button>
              </li>
            ))}
          </ol>
        )}
        {picked && cal && (
          <aside className="sched-card" aria-label={picked.title}>
            <button type="button" className="sched-x" aria-label="Close" onClick={() => setSel(null)}>
              ×
            </button>
            <div className="sched-kind" style={{ color: kindOf(picked.kind)[1] }}>
              <i style={{ background: kindOf(picked.kind)[1] }} />
              {kindOf(picked.kind)[0]}
              {picked.done && <span className="tag ok">Done</span>}
              {picked.hidden && <span className="tag private">Private</span>}
            </div>
            <h2>{picked.title}</h2>
            <p className="when">
              {whenText(picked)} · {rel(cal, picked.t)}
            </p>
            <p className="hint">{[picked.source, picked.place].filter(Boolean).join(' · ')}</p>
            {picked.note && <p className="hint">{picked.note}</p>}
            <div className="chips">
              {pickedTask && (
                <>
                  <button type="button" className="chip gold" disabled={tasksBusy} onClick={() => finish(pickedTask)}>
                    Done
                  </button>
                  <button type="button" className="chip" onClick={() => setEditing(pickedTask)}>
                    Change
                  </button>
                </>
              )}
              <button type="button" className={`chip${pickedTask ? '' : ' gold'}`} onClick={() => onAsk(`About “${picked.title}” (${whenText(picked)}): `)}>
                Ask her about this
              </button>
              {picked.kind === 'event' && (
                <button type="button" className="chip" onClick={() => onAsk(`Move “${picked.title}” on ${fmtDay(cal, picked.t)} to `)}>
                  Move it
                </button>
              )}
              {picked.kind === 'card' && !picked.done && (
                <button type="button" className="chip" onClick={() => onAsk(`Mark the Trello card “${picked.title}” complete.`)}>
                  Mark complete
                </button>
              )}
              {picked.url && (
                <a className="chip" href={picked.url} target="_blank" rel="noreferrer noopener">
                  Open ↗
                </a>
              )}
            </div>
            {picked.kind !== 'note' && picked.kind !== 'task' && <p className="hint">These put the words in the Stream for you to send. She proposes any change as a card, and nothing moves until you confirm it.</p>}
          </aside>
        )}
       </div>
        {panel && <TasksPanel tasks={tasks} error={tasksError} busy={tasksBusy} onAdd={() => setEditing('new')} onEdit={setEditing} onDone={finish} onClose={() => setPanel(false)} />}
      </div>
      {editing && <TaskDialog task={editing === 'new' ? null : editing} onSaved={(next) => { setTasks(next); setTasksError(null); setEditing(null); }} onClose={() => setEditing(null)} />}
    </div>
  );
}
