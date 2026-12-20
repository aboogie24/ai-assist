import { ApiError, atlasAgo, atlasNodeSize, atlasQuiet, atlasWithin, entityReviewAsk, focusAtlas, layoutAtlas, ME_ID, searchAtlas, sortAtlas, type Atlas as AtlasData, type AtlasOrder, type AtlasSince, type Client, type Connection, type EntityDetail, type EntityKind, type EntityPatch } from '@ai-assist/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Keyboard, Linking, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEdges } from './layout';
import { c } from './screens';

// The map is laid out on a fixed canvas, taller than wide for a phone, then moved and scaled with the fingers.
const W = 560;
const H = 760;
const MAX_ZOOM = 3.2;
const KINDS: EntityKind[] = ['person', 'project', 'topic', 'place', 'org'];
const SINCE: Record<AtlasSince, string> = { any: 'Any time', month: 'This month', week: 'This week' };
const ORDER: [AtlasOrder, string][] = [['recent', 'Newest'], ['most', 'Most said'], ['name', 'Name']];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const LABEL: Record<EntityKind, string> = { person: 'People', project: 'Projects', topic: 'Topics', place: 'Places', org: 'Orgs' };
const TONE: Record<EntityKind, string> = { person: c.gold, project: c.lapis, topic: c.muted, place: c.ok, org: c.clay };
const INK: Record<EntityKind, string> = { person: '#1b1206', project: '#0b1030', topic: '#17111f', place: '#0c2417', org: '#ffffff' };

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Could not reach the server.');
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Atlas: the people, projects and topics in your memory as a map. Pinch to zoom, drag to move, tap one to open it. */
export function Atlas({
  api,
  busy,
  onTalk, onAsk,
  onReview,
}: {
  api: Client;
  /** She is already answering something, so a review cannot start yet. */
  busy: boolean;
  onTalk: (entity: { id: string; name: string }) => void;
  /** Says something about one entry on the owner's behalf, scoped to it. */
  onAsk: (entity: { id: string; name: string }, text: string) => void;
  onReview: () => void;
}) {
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
  const [showDupes, setShowDupes] = useState(false);
  /** Choosing what the picked place is the same as; the text narrows the list. */
  const [merging, setMerging] = useState<string | null>(null);
  /** The other end of the connection being explained. */
  const [why, setWhy] = useState<string | null>(null);
  const [conn, setConn] = useState<Connection | null>(null);
  /** Show only what came up lately. */
  const [since, setSince] = useState<AtlasSince>('any');
  /** The same entries as a list instead of a map. */
  const [listing, setListing] = useState(false);
  const [order, setOrder] = useState<AtlasOrder>('recent');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  /** Zoomed in far enough that every name has room. */
  const [close, setClose] = useState(false);

  /** How much of the screen the keyboard covers, so the sheet can sit above it. */
  const [keys, setKeys] = useState(0);
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', (e) => setKeys(e.endCoordinates.height));
    const down = Keyboard.addListener('keyboardDidHide', () => setKeys(0));
    return () => {
      up.remove();
      down.remove();
    };
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await api.atlas());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setDetail(null);
    setNote('');
    setConfirmHide(false);
    setMerging(null);
    setWhy(null);
    if (!picked) {
      setFocus(false);
      return;
    }
    let live = true;
    api.entity(picked).then(
      (d) => live && setDetail(d),
      (err) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [api, picked]);

  useEffect(() => {
    setConn(null);
    if (!picked || !why) return;
    let live = true;
    api.connection(picked, why).then(
      (found) => live && setConn(found),
      (err) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [api, picked, why]);

  const map = useMemo(() => (data && focus && picked && data.nodes.some((n) => n.id === picked) ? focusAtlas(data, picked) : data), [data, focus, picked]);
  const centre = focus && picked ? picked : undefined;
  const pos = useMemo(() => (map ? layoutAtlas(map, W, H, centre) : new Map<string, { x: number; y: number }>()), [map, centre]);
  // "Now" is taken when the map arrives, so the picture does not change under the finger.
  const now = useMemo(() => new Date(), [data]);
  const visible = useMemo(() => new Set((map?.nodes ?? []).filter((n) => n.me || n.id === picked || (show.has(n.kind) && atlasWithin(n, since, now))).map((n) => n.id)), [map, show, picked, since, now]);
  /** What came up most recently, to open without finding it on the map. */
  const lately = useMemo(() => sortAtlas((data?.nodes ?? []).filter((n) => !n.me && show.has(n.kind) && !atlasQuiet(n, now)), 'recent').slice(0, 6), [data, show, now]);
  const listed = useMemo(() => sortAtlas((data?.nodes ?? []).filter((n) => show.has(n.kind) && atlasWithin(n, since, now)), order), [data, show, since, now, order]);
  const near = useMemo(() => {
    const out = new Set<string>();
    if (picked) for (const e of data?.edges ?? []) if (e.a === picked || e.b === picked) out.add(e.a === picked ? e.b : e.a);
    return out;
  }, [data, picked]);
  const names = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const others = useMemo(() => (data?.nodes ?? []).filter((n) => !n.me), [data]);
  const found = useMemo(() => searchAtlas(others, query), [others, query]);
  const dupes = useMemo(() => (data?.duplicates ?? []).filter((d) => names.has(d.a) && names.has(d.b)), [data, names]);
  // A crowded map names only the bigger circles until you zoom in; what is picked and its neighbours are always named.
  const crowded = visible.size > 30;

  // ---------- moving and zooming the map ----------

  const frame = useRef<React.ComponentRef<typeof View>>(null);
  /** Where the map's frame sits on the screen, and how big it is. */
  const box = useRef({ x: 0, y: 0, w: 0, h: 0, fit: 1 });
  /** The canvas is scaled about its own middle, then moved by (tx, ty). */
  const view = useRef({ tx: 0, ty: 0, s: 1 });
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const [placed, setPlaced] = useState(false);

  const apply = useCallback(() => {
    const v = view.current;
    const b = box.current;
    // Keep the middle of the map somewhere inside the frame, so it can never be lost off screen.
    v.tx = clamp(v.tx, -W / 2, b.w - W / 2);
    v.ty = clamp(v.ty, -H / 2, b.h - H / 2);
    tx.setValue(v.tx);
    ty.setValue(v.ty);
    scale.setValue(v.s);
    setClose(v.s > b.fit * 1.7);
  }, [tx, ty, scale]);

  // A focused map always starts whole, and so does the full map when focus ends.
  useEffect(() => {
    const b = box.current;
    if (!b.w) return;
    // The sheet covers the lower half while something is picked, so a focused map is drawn small enough to sit above it.
    view.current = focus ? { tx: (b.w - W) / 2, ty: (b.h * 0.52 - H) / 2, s: b.fit * 0.8 } : { tx: (b.w - W) / 2, ty: (b.h - H) / 2, s: b.fit };
    apply();
  }, [focus, focus ? picked : null, apply]);

  function open(id: string) {
    const node = names.get(id);
    if (node && !node.me) setShow((old) => (old.has(node.kind) ? old : new Set([...old, node.kind])));
    setQuery('');
    setShowDupes(false);
    Keyboard.dismiss();
    // Close enough to read the names around it.
    if (!focus && box.current.w) {
      view.current.s = Math.max(view.current.s, Math.min(MAX_ZOOM, box.current.fit * 1.8));
      apply();
    }
    setPicked(id);
  }

  const onFrame = useCallback(() => {
    frame.current?.measureInWindow((x: number, y: number, w: number, h: number) => {
      if (!w || !h) return;
      const was = box.current;
      const first = was.w === 0;
      const fit = Math.min(w / W, h / H);
      box.current = { x, y, w, h, fit };
      if (first) view.current = { tx: (w - W) / 2, ty: (h - H) / 2, s: fit };
      else if (Math.abs(was.w - w) > 1 || Math.abs(was.h - h) > 1) {
        // The frame changed size under the map (the phone was opened or closed): what was in the middle stays in
        // the middle, as large against the new frame as it was against the old.
        const v = view.current;
        const cx = (was.w / 2 - v.tx - W / 2) / v.s;
        const cy = (was.h / 2 - v.ty - H / 2) / v.s;
        v.s = clamp((v.s * fit) / was.fit, fit * 0.5, MAX_ZOOM);
        v.tx = w / 2 - W / 2 - cx * v.s;
        v.ty = h / 2 - H / 2 - cy * v.s;
      }
      apply();
      setPlaced(true);
    });
  }, [apply]);

  // The sheet covers the lower half, so bring whatever was picked into the part of the map still showing.
  useEffect(() => {
    const p = picked ? pos.get(picked) : undefined;
    const b = box.current;
    if (!p || !b.w) return;
    const v = view.current;
    const x = v.tx + W / 2 + (p.x - W / 2) * v.s;
    const y = v.ty + H / 2 + (p.y - H / 2) * v.s;
    const toX = clamp(x, 60, b.w - 60);
    const toY = clamp(y, 50, b.h * 0.32);
    if (toX === x && toY === y) return;
    v.tx = clamp(v.tx + toX - x, -W / 2, b.w - W / 2);
    v.ty = clamp(v.ty + toY - y, -H / 2, b.h - H / 2);
    Animated.parallel([
      Animated.timing(tx, { toValue: v.tx, duration: 220, useNativeDriver: false }),
      Animated.timing(ty, { toValue: v.ty, duration: 220, useNativeDriver: false }),
    ]).start();
  }, [picked, pos, tx, ty]);

  const hand = useRef({ mode: 0, x: 0, y: 0, tx: 0, ty: 0, dist: 1, s: 1, cx: 0, cy: 0, lift: null as string | null });
  /** A circle held down long enough to be picked up: the next drag moves it, not the map. */
  const lift = useRef<{ id: string; out: number } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  /** Where the circle being moved is right now. */
  const [moved, setMoved] = useState<{ id: string; x: number; y: number } | null>(null);
  const movedRef = useRef(moved);
  movedRef.current = moved;
  const drop = useRef<(id: string, x: number, y: number) => void>(() => {});
  drop.current = (id, x, y) => {
    // Kept where it was dropped, here and on the server, so it is there on every device.
    const pin = { x: clamp(x / W, 0.04, 0.96), y: clamp(y / H, 0.06, 0.94) };
    setData((d) => (d ? { ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, pin } : n)) } : d));
    setMoved(null);
    api.updateEntity(id, { pin }).catch((err) => {
      setError(errorText(err));
      void load();
    });
  };
  const pan = useMemo(() => {
    const wants = (touches: number, dx: number, dy: number) => touches >= 2 || Math.abs(dx) + Math.abs(dy) > 8;
    return PanResponder.create({
      onMoveShouldSetPanResponder: (e, g) => wants(e.nativeEvent.touches.length, g.dx, g.dy),
      // Taken from a circle under the finger too, once the finger moves: that is a drag, not a tap.
      onMoveShouldSetPanResponderCapture: (e, g) => wants(e.nativeEvent.touches.length, g.dx, g.dy),
      onPanResponderGrant: () => {
        const l = lift.current;
        // Still held, or let go of only because this drag took the touch over.
        hand.current.lift = l && (!l.out || Date.now() - l.out < 200) ? l.id : null;
        lift.current = null;
        hand.current.mode = 0;
      },
      onPanResponderMove: (e) => {
        const t = e.nativeEvent.touches;
        const h = hand.current;
        const v = view.current;
        const b = box.current;
        if (t.length >= 2) {
          const dist = Math.hypot(t[0]!.pageX - t[1]!.pageX, t[0]!.pageY - t[1]!.pageY) || 1;
          const mx = (t[0]!.pageX + t[1]!.pageX) / 2 - b.x;
          const my = (t[0]!.pageY + t[1]!.pageY) / 2 - b.y;
          if (h.mode !== 2) {
            // Remember which point of the map is between the fingers, so it stays there as the map grows.
            Object.assign(h, { mode: 2, dist, s: v.s, cx: (mx - v.tx - W / 2) / v.s, cy: (my - v.ty - H / 2) / v.s });
          }
          v.s = clamp((h.s * dist) / h.dist, b.fit * 0.5, MAX_ZOOM);
          v.tx = mx - W / 2 - h.cx * v.s;
          v.ty = my - H / 2 - h.cy * v.s;
        } else if (t.length === 1 && h.lift) {
          h.mode = 3;
          setMoved({ id: h.lift, x: (t[0]!.pageX - b.x - v.tx - W / 2) / v.s + W / 2, y: (t[0]!.pageY - b.y - v.ty - H / 2) / v.s + H / 2 });
          return;
        } else if (t.length === 1) {
          if (h.mode !== 1) Object.assign(h, { mode: 1, x: t[0]!.pageX, y: t[0]!.pageY, tx: v.tx, ty: v.ty });
          v.tx = h.tx + t[0]!.pageX - h.x;
          v.ty = h.ty + t[0]!.pageY - h.y;
        }
        apply();
      },
      onPanResponderRelease: () => {
        const m = movedRef.current;
        if (hand.current.lift && m) drop.current(m.id, m.x, m.y);
        Object.assign(hand.current, { mode: 0, lift: null });
        setLifted(null);
      },
      onPanResponderTerminate: () => {
        Object.assign(hand.current, { mode: 0, lift: null });
        setMoved(null);
        setLifted(null);
      },
    });
  }, [apply]);

  const at = (id: string) => (moved?.id === id ? moved : pos.get(id)!);

  // ---------- changes ----------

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

  async function change(patch: EntityPatch) {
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

  async function merge(id: string, into: string) {
    setError(null);
    try {
      await api.mergeEntity(id, into);
      setMerging(null);
      if (picked === id) setPicked(into);
      else if (picked === into) setDetail(await api.entity(into));
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  /** Adds a memory about what is picked, then re-reads the map so it shows at once. */
  async function remember() {
    const text = note.trim();
    if (!text || !picked || !detail || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.addFact({ text, subject: detail.node.me ? undefined : detail.node.name });
      setNote('');
      setDetail(await api.entity(picked, true));
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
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

  const edges = useEdges();
  const empty = data && data.nodes.length === 0;

  return (
    <View style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]}>
      <View style={s.bar}>
        <Text style={s.barTitle}>Atlas</Text>
        <Pressable style={[s.chip, working && s.dim]} disabled={working} onPress={() => void rebuild()} accessibilityRole="button" accessibilityHint="Asks the model to find people, projects and topics in your normal memories. Private ones are never sent.">
          <Text style={s.chipText}>{working ? 'Looking…' : 'Look for more'}</Text>
        </Pressable>
        <Pressable style={[s.chip, s.chipGold, busy && s.dim]} disabled={busy} onPress={onReview} accessibilityRole="button">
          <Text style={[s.chipText, s.chipGoldText]}>Review my week</Text>
        </Pressable>
      </View>

      <View style={s.find}>
        <TextInput
          style={s.findInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Find on the map"
          placeholderTextColor={c.muted}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Find a person, project or topic on the map"
          onSubmitEditing={() => {
            if (found[0]) open(found[0].id);
          }}
        />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.kinds} contentContainerStyle={s.kindsBody} keyboardShouldPersistTaps="handled">
        {dupes.length > 0 ? (
          <Pressable style={[s.chip, showDupes && s.chipGold]} onPress={() => setShowDupes((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: showDupes }}>
            <Text style={[s.chipText, showDupes && s.chipGoldText]}>{dupes.length === 1 ? '1 duplicate?' : `${dupes.length} duplicates?`}</Text>
          </Pressable>
        ) : null}
        {focus ? (
          <Pressable style={[s.chip, s.chipGold]} onPress={() => setFocus(false)} accessibilityRole="button">
            <Text style={[s.chipText, s.chipGoldText]}>Show all</Text>
          </Pressable>
        ) : null}
        <Pressable style={[s.chip, listing && s.chipGold]} onPress={() => setListing((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: listing }} accessibilityHint="The same entries as a list you can sort">
          <Text style={[s.chipText, listing && s.chipGoldText]}>List</Text>
        </Pressable>
        <Pressable
          style={[s.chip, since !== 'any' && s.chipGold]}
          onPress={() => setSince((v) => (v === 'any' ? 'month' : v === 'month' ? 'week' : 'any'))}
          accessibilityRole="button"
          accessibilityLabel={`Showing ${SINCE[since].toLowerCase()}. Tap to change.`}
        >
          <Text style={[s.chipText, since !== 'any' && s.chipGoldText]}>{SINCE[since]}</Text>
        </Pressable>
        {KINDS.map((k) => {
          const on = show.has(k);
          return (
            <Pressable
              key={k}
              style={[s.chip, on && { backgroundColor: TONE[k], borderColor: TONE[k] }]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() =>
                setShow((old) => {
                  const next = new Set(old);
                  if (next.has(k)) next.delete(k);
                  else next.add(k);
                  return next;
                })
              }
            >
              <Text style={[s.chipText, on && { color: INK[k] }]}>{LABEL[k]}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {error ? (
        <Text style={s.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      {lately.length > 0 && picked === null && !query.trim() && !listing && !showDupes ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.kinds} contentContainerStyle={s.latelyBody} keyboardShouldPersistTaps="handled" accessibilityLabel="Came up lately">
          <Text style={s.latelyTitle}>Lately</Text>
          {lately.map((n) => (
            <Pressable key={n.id} style={s.latelyChip} onPress={() => open(n.id)} accessibilityRole="button" accessibilityLabel={`${n.name}, ${LABEL[n.kind]}`}>
              <View style={[s.foundDot, { backgroundColor: TONE[n.kind] }]} />
              <Text style={s.chipText} numberOfLines={1}>
                {n.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View ref={frame} style={s.frame} onLayout={onFrame} {...pan.panHandlers}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setPicked(null)} accessibilityLabel="Map background" />
        {empty ? (
          <Text style={s.empty}>Nothing on the map yet. It fills in as you tell me about the people and projects in your life, and from connected sources. “Look for more” asks the model to find them in what is already here.</Text>
        ) : null}
        <Animated.View pointerEvents="box-none" style={[s.canvas, { opacity: placed ? 1 : 0, transform: [{ translateX: tx }, { translateY: ty }, { scale }] }]}>
          {map?.edges
            .filter((e) => visible.has(e.a) && visible.has(e.b))
            .map((e) => {
              const a = at(e.a);
              const b = at(e.b);
              const len = Math.hypot(b.x - a.x, b.y - a.y);
              const thick = Math.min(5, 0.8 + e.weight * 0.6);
              const lit = picked !== null && (e.a === picked || e.b === picked);
              const tone = lit ? c.gold : c.line;
              return (
                <View
                  key={`${e.a}-${e.b}`}
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    left: (a.x + b.x) / 2 - len / 2,
                    top: (a.y + b.y) / 2 - thick / 2,
                    width: len,
                    height: thick,
                    borderRadius: thick / 2,
                    backgroundColor: e.source ? 'transparent' : tone,
                    opacity: picked && !lit ? 0.25 : 1,
                    transform: [{ rotate: `${Math.atan2(b.y - a.y, b.x - a.x)}rad` }],
                    flexDirection: 'row',
                    overflow: 'hidden',
                  }}
                >
                  {/* Found only in a source, not in anything you told her: drawn as dashes. */}
                  {e.source ? Array.from({ length: Math.ceil(len / 11) }, (_, i) => <View key={i} style={{ width: 5, height: thick, marginRight: 6, backgroundColor: tone }} />) : null}
                </View>
              );
            })}
          {map?.nodes
            .filter((n) => visible.has(n.id))
            .map((n) => {
              const p = at(n.id);
              const r = atlasNodeSize(n);
              const dim = picked !== null && picked !== n.id && !near.has(n.id);
              const named = !crowded || close || n.me || picked === n.id || (picked !== null && near.has(n.id)) || r >= 17;
              return (
                <View key={n.id} pointerEvents="box-none" style={[s.node, { left: p.x - 70, top: p.y - r, opacity: dim ? 0.25 : atlasQuiet(n, now) && picked !== n.id ? 0.45 : 1 }]}>
                  <Pressable
                    hitSlop={Math.max(4, 22 - r)}
                    onPress={() => setPicked(n.id)}
                    onLongPress={
                      n.me || focus
                        ? undefined
                        : () => {
                            lift.current = { id: n.id, out: 0 };
                            setLifted(n.id);
                          }
                    }
                    delayLongPress={280}
                    onPressOut={() => {
                      if (lift.current) lift.current.out = Date.now();
                      if (hand.current.mode !== 3) setLifted(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={n.me ? `You, ${n.factCount} memories about you` : `${n.name}, ${n.kind}, ${n.factCount} memories, ${n.itemCount} items`}
                    accessibilityState={{ selected: picked === n.id }}
                    style={[s.dot, { width: r * 2, height: r * 2, borderRadius: r, backgroundColor: TONE[n.kind] }, n.me && s.dotMe, picked === n.id && s.dotPicked, lifted === n.id && s.dotLifted]}
                  />
                  {named ? (
                    <Text style={[s.nodeText, n.me && s.nodeTextMe]} numberOfLines={1} pointerEvents="none">
                      {n.name}
                    </Text>
                  ) : null}
                </View>
              );
            })}
        </Animated.View>

        {listing && !query.trim() && !showDupes ? (
          <ScrollView style={[s.over, s.list]} contentContainerStyle={s.overBody} keyboardShouldPersistTaps="handled">
            <View style={s.row}>
              {ORDER.map(([k, label]) => (
                <Pressable key={k} style={[s.chip, s.small, order === k && s.chipGold]} onPress={() => setOrder(k)} accessibilityRole="button" accessibilityState={{ selected: order === k }}>
                  <Text style={[s.smallText, order === k && s.chipGoldText]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            {listed.length === 0 ? <Text style={s.hint}>Nothing matches. Try “Any time”, or turn a kind back on.</Text> : null}
            {listed.map((n) => {
              const ago = atlasAgo(n, now);
              return (
                <Pressable
                  key={n.id}
                  style={[s.foundRow, atlasQuiet(n, now) && s.dim]}
                  onPress={() => {
                    setListing(false);
                    open(n.id);
                  }}
                  accessibilityRole="button"
                >
                  <View style={[s.foundDot, { backgroundColor: TONE[n.kind] }]} />
                  <Text style={[s.fact, s.listName]} numberOfLines={1}>
                    {n.name}
                  </Text>
                  <Text style={s.factSrc} numberOfLines={1}>
                    {n.factCount + n.itemCount} {n.factCount + n.itemCount === 1 ? 'mention' : 'mentions'}
                    {ago ? ` · ${ago}` : ''}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {query.trim() ? (
          <ScrollView style={s.over} contentContainerStyle={s.overBody} keyboardShouldPersistTaps="handled">
            {found.length === 0 ? <Text style={s.hint}>Nothing on the map by that name.</Text> : null}
            {found.map((n) => (
              <Pressable key={n.id} style={s.foundRow} onPress={() => open(n.id)} accessibilityRole="button">
                <View style={[s.foundDot, { backgroundColor: TONE[n.kind] }]} />
                <Text style={s.fact}>{n.name}</Text>
                <Text style={s.factSrc}>· {n.kind}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : showDupes && dupes.length > 0 ? (
          <ScrollView style={s.over} contentContainerStyle={s.overBody}>
            <Text style={s.hint}>Merging keeps one name; everything that mentions either then counts for it. No memory is changed, and nothing is merged unless you say so.</Text>
            {dupes.map((d) => {
              const a = names.get(d.a)!;
              const b = names.get(d.b)!;
              // Offer the fuller name first; between two as full, the one more is said about.
              const words = (n: { name: string }) => n.name.trim().split(/\s+/).length;
              const mentions = (n: { factCount: number; itemCount: number }) => n.factCount * 3 + n.itemCount;
              const [first, second] = words(b) > words(a) || (words(b) === words(a) && mentions(b) > mentions(a)) ? [b, a] : [a, b];
              return (
                <View key={`${d.a}-${d.b}`} style={s.dupe}>
                  <Text style={s.fact}>
                    {a.name} and {b.name}
                  </Text>
                  <Text style={s.factSrc}>{d.reason}</Text>
                  <View style={s.row}>
                    <Pressable style={[s.chip, s.small, s.chipGold]} onPress={() => void merge(second.id, first.id)} accessibilityRole="button">
                      <Text style={[s.smallText, s.chipGoldText]}>Same: keep “{first.name}”</Text>
                    </Pressable>
                    <Pressable style={[s.chip, s.small]} onPress={() => void merge(first.id, second.id)} accessibilityRole="button">
                      <Text style={s.smallText}>Same: keep “{second.name}”</Text>
                    </Pressable>
                    <Pressable style={[s.chip, s.small]} onPress={() => void apart(a.id, b.id)} accessibilityRole="button">
                      <Text style={s.smallText}>Different</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      {picked ? (
        <View style={[s.sheet, keys > 0 && { bottom: keys }]} accessibilityLiveRegion="polite">
          {!detail ? (
            <Text style={s.hint}>…</Text>
          ) : (
            <ScrollView contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled">
              <View style={s.sheetHead}>
                {detail.node.me ? (
                  <Text style={s.name}>Me</Text>
                ) : (
                <TextInput
                  key={detail.node.id + detail.node.name}
                  style={s.name}
                  defaultValue={detail.node.name}
                  maxLength={60}
                  returnKeyType="done"
                  accessibilityLabel="Name"
                  onSubmitEditing={(e) => {
                    const name = e.nativeEvent.text.trim();
                    if (name.length >= 2 && name !== detail.node.name) void change({ name });
                  }}
                />
                )}
                <Pressable style={s.close} onPress={() => setPicked(null)} accessibilityRole="button" accessibilityLabel="Close">
                  <Text style={s.chipText}>✕</Text>
                </Pressable>
              </View>
              {detail.node.me ? <Text style={s.hint}>You, in the middle of your map. Solid lines go to the people, projects and topics in what you have told me. Dashed lines go to ones I only found in your notes, cards, calendar or mail.</Text> : null}
              <View style={s.row}>
                {(detail.node.me ? [] : KINDS).map((k) => {
                  const on = detail.node.kind === k;
                  return (
                    <Pressable key={k} style={[s.chip, s.small, on && { backgroundColor: TONE[k], borderColor: TONE[k] }]} disabled={on} onPress={() => void change({ kind: k })} accessibilityRole="button" accessibilityState={{ selected: on }}>
                      <Text style={[s.smallText, on && { color: INK[k] }]}>{k}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {detail.aliases.length > 0 ? <Text style={s.hint}>Also matched as: {detail.aliases.join(', ')}</Text> : null}
              {(() => {
                const node = names.get(detail.node.id);
                const ago = node ? atlasAgo(node, now) : '';
                return ago ? <Text style={s.hint}>Last came up {ago}{node && atlasQuiet(node, now) ? ' · quiet for a while, so drawn faded' : ''}</Text> : null;
              })()}
              <View style={s.row}>
                <Pressable style={[s.chip, s.chipGold]} onPress={() => onTalk({ id: detail.node.id, name: detail.node.name })} accessibilityRole="button">
                  <Text style={[s.chipText, s.chipGoldText]}>Talk about this</Text>
                </Pressable>
                {detail.node.me ? null : (
                  <Pressable style={[s.chip, busy && s.dim]} disabled={busy} onPress={() => onAsk({ id: detail.node.id, name: detail.node.name }, entityReviewAsk(detail.node.name))} accessibilityRole="button" accessibilityHint="Asks her where things stand with this">
                    <Text style={s.chipText}>Review this</Text>
                  </Pressable>
                )}
                <Pressable style={[s.chip, focus && s.chipGold]} onPress={() => setFocus((f) => !f)} accessibilityRole="button" accessibilityState={{ selected: focus }} accessibilityHint="Shows only this and what it is connected to">
                  <Text style={[s.chipText, focus && s.chipGoldText]}>{focus ? 'Focused · show all' : 'Focus'}</Text>
                </Pressable>
                {names.get(detail.node.id)?.pin ? (
                  <Pressable style={s.chip} onPress={() => void change({ pin: null })} accessibilityRole="button" accessibilityHint="Lets the map place this again">
                    <Text style={s.chipText}>Moved by you · put back</Text>
                  </Pressable>
                ) : null}
                {detail.node.me ? null : (
                  <Pressable style={[s.chip, merging !== null && s.chipGold]} onPress={() => setMerging((m) => (m === null ? '' : null))} accessibilityRole="button" accessibilityState={{ expanded: merging !== null }}>
                    <Text style={[s.chipText, merging !== null && s.chipGoldText]}>Same as…</Text>
                  </Pressable>
                )}
                {detail.node.me ? null : (
                  <Pressable style={[s.chip, detail.node.alwaysAllow && s.chipGold]} onPress={() => void change({ alwaysAllow: !detail.node.alwaysAllow })} accessibilityRole="button" accessibilityState={{ selected: Boolean(detail.node.alwaysAllow) }}>
                    <Text style={[s.chipText, detail.node.alwaysAllow && s.chipGoldText]}>{detail.node.alwaysAllow ? 'Private always allowed · stop' : 'Always allow private'}</Text>
                  </Pressable>
                )}
                {detail.node.me ? null : confirmHide ? (
                  <Pressable style={[s.chip, s.danger]} onPress={() => void change({ hidden: true })} accessibilityRole="button">
                    <Text style={[s.chipText, { color: c.clay }]}>Yes, take it off the map</Text>
                  </Pressable>
                ) : (
                  <Pressable style={s.chip} onPress={() => setConfirmHide(true)} accessibilityRole="button">
                    <Text style={s.chipText}>Take off the map</Text>
                  </Pressable>
                )}
              </View>

              {merging !== null && !detail.node.me ? (
                <View style={s.box}>
                  <Text style={s.hint}>If {detail.node.name} is the same as something else on the map, find it and tap it. That one keeps its name and also answers to “{detail.node.name}”. No memory is changed. A standing allowance for private things is kept only if both had it.</Text>
                  <TextInput style={s.findInput} value={merging} onChangeText={setMerging} placeholder="Same as…" placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} accessibilityLabel={`${detail.node.name} is the same as`} />
                  <View style={s.row}>
                    {(merging.trim() ? searchAtlas(others, merging, 6) : others.filter((n) => n.kind === detail.node.kind).slice(0, 6))
                      .filter((n) => n.id !== detail.node.id)
                      .map((n) => (
                        <Pressable key={n.id} style={[s.chip, s.small, { backgroundColor: TONE[n.kind], borderColor: TONE[n.kind] }]} onPress={() => void merge(detail.node.id, n.id)} accessibilityRole="button" accessibilityLabel={`Merge into ${n.name}`}>
                          <Text style={[s.smallText, { color: INK[n.kind] }]}>{n.name}</Text>
                        </Pressable>
                      ))}
                  </View>
                </View>
              ) : null}

              <TextInput
                style={[s.findInput, saving && s.dim]}
                value={note}
                onChangeText={setNote}
                editable={!saving}
                maxLength={1000}
                placeholder={detail.node.me ? 'Something to remember about you…' : `Something to remember about ${detail.node.name}…`}
                placeholderTextColor={c.muted}
                returnKeyType="done"
                accessibilityLabel={detail.node.me ? 'Add a memory about you' : `Add a memory about ${detail.node.name}`}
                onSubmitEditing={() => void remember()}
              />
              {detail.related.length > 0 ? (
                <>
                  <Text style={s.h2}>Connected to</Text>
                  <Text style={s.hint}>A name opens it. The number shows why they are joined.</Text>
                  <View style={s.row}>
                    {detail.related.map((r) => (
                      <View key={r.id} style={s.rel}>
                        <Pressable style={[s.chip, s.small, s.relName, r.id === ME_ID ? s.chipMe : { backgroundColor: TONE[r.kind], borderColor: TONE[r.kind] }]} onPress={() => setPicked(r.id)} accessibilityRole="button">
                          <Text style={[s.smallText, { color: r.id === ME_ID ? '#1b1206' : INK[r.kind] }]}>{r.name}</Text>
                        </Pressable>
                        <Pressable style={[s.chip, s.small, s.relWhy, why === r.id && s.chipGold]} onPress={() => setWhy((w) => (w === r.id ? null : r.id))} accessibilityRole="button" accessibilityLabel={`Why ${r.name} is connected`} accessibilityState={{ expanded: why === r.id }}>
                          <Text style={[s.smallText, why === r.id && s.chipGoldText]}>
                            {r.weight} {why === r.id ? '▴' : '▾'}
                          </Text>
                        </Pressable>
                      </View>
                    ))}
                  </View>
                  {why ? (
                    <View style={s.box} accessibilityLiveRegion="polite">
                      {!conn ? (
                        <Text style={s.hint}>…</Text>
                      ) : (
                        <>
                          <Text style={s.hint}>
                            {conn.a.me || conn.b.me
                              ? `What joins you to ${conn.a.me ? conn.b.name : conn.a.name}: ${conn.factCount} ${conn.factCount === 1 ? 'memory names' : 'memories name'} them${conn.itemCount ? `, and ${conn.itemCount} of your notes, cards, events or emails` : ''}.`
                              : `${conn.a.name} and ${conn.b.name} appear together in ${conn.factCount} ${conn.factCount === 1 ? 'memory' : 'memories'} and ${conn.itemCount} ${conn.itemCount === 1 ? 'item' : 'items'}.`}
                          </Text>
                          {conn.facts.map((f) => (
                            <Text key={f.id} style={s.fact}>
                              {f.subject !== 'You' ? <Text style={s.factSrc}>{f.subject} · </Text> : null}
                              {f.text}
                              {f.sensitivity === 'private' ? <Text style={s.private}>  private</Text> : null}
                            </Text>
                          ))}
                          {conn.items.map((it) => (
                            <Text key={it.id} style={s.fact}>
                              <Text style={s.factSrc}>
                                {it.source} · {it.place} ·{' '}
                              </Text>
                              {it.title}
                              {it.sensitivity === 'private' ? <Text style={s.private}>  private</Text> : null}
                            </Text>
                          ))}
                        </>
                      )}
                    </View>
                  ) : null}
                </>
              ) : null}

              {detail.upcoming.length > 0 ? <Text style={s.h2}>Coming up ({detail.upcoming.length})</Text> : null}
              {detail.upcoming.map((it) => (
                <Text key={it.id} style={s.fact}>
                  <Text style={s.factSrc}>
                    {it.dueAt ? when(it.dueAt) : ''} · {it.kind === 'event' ? it.source : `due · ${it.source}`} ·{' '}
                  </Text>
                  {it.title}
                  {it.sensitivity === 'private' ? <Text style={s.private}>  private</Text> : null}
                </Text>
              ))}

              <Text style={s.h2}>{detail.node.me ? 'What you told me about you' : 'What you told me'} ({detail.node.factCount})</Text>
              {detail.facts.length === 0 ? <Text style={s.hint}>Nothing in memory names this yet.</Text> : null}
              {detail.facts.map((f) => (
                <Text key={f.id} style={s.fact}>
                  {f.subject !== 'You' ? <Text style={s.factSrc}>{f.subject} · </Text> : null}
                  {f.text}
                  {f.sensitivity === 'private' ? <Text style={s.private}>  private</Text> : null}
                </Text>
              ))}

              {detail.node.me ? null : <Text style={s.h2}>From your sources ({detail.node.itemCount})</Text>}
              {!detail.node.me && detail.items.length === 0 ? <Text style={s.hint}>No connected note, card, event or email mentions this.</Text> : null}
              {detail.items.map((it) => {
                const url = it.url && it.url.startsWith('https://') ? it.url : null;
                return (
                  <Text key={it.id} style={s.fact}>
                    <Text style={s.factSrc}>
                      {it.source} · {it.place} ·{' '}
                    </Text>
                    {url ? (
                      <Text style={s.link} onPress={() => void Linking.openURL(url)} accessibilityRole="link">
                        {it.title}
                      </Text>
                    ) : (
                      it.title
                    )}
                    {it.sensitivity === 'private' ? <Text style={s.private}>  private</Text> : null}
                  </Text>
                );
              })}
            </ScrollView>
          )}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  dim: { opacity: 0.5 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: 1 },
  barTitle: { color: c.text, fontSize: 20, fontWeight: '600', flex: 1 },
  kinds: { flexGrow: 0 },
  latelyBody: { gap: 8, paddingHorizontal: 14, paddingBottom: 10, alignItems: 'center' },
  latelyTitle: { color: c.muted, fontSize: 11, fontWeight: '600', letterSpacing: 0.9, textTransform: 'uppercase' },
  latelyChip: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 200, minHeight: 40, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12 },
  kindsBody: { gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 7, paddingHorizontal: 13 },
  chipText: { color: c.text, fontSize: 13 },
  chipGold: { backgroundColor: c.gold, borderColor: c.gold },
  chipGoldText: { color: '#1b1206', fontWeight: '600' },
  danger: { borderColor: c.clay },
  small: { paddingVertical: 5, paddingHorizontal: 10 },
  smallText: { color: c.muted, fontSize: 12 },
  error: { color: c.clay, fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  frame: { flex: 1, overflow: 'hidden' },
  empty: { color: c.muted, fontSize: 14, lineHeight: 21, padding: 24, textAlign: 'center' },
  canvas: { position: 'absolute', left: 0, top: 0, width: W, height: H },
  node: { position: 'absolute', width: 140, alignItems: 'center' },
  dot: { borderWidth: 2, borderColor: c.bg },
  dotMe: { backgroundColor: c.text, borderColor: c.gold, borderWidth: 4 },
  nodeTextMe: { fontSize: 15, fontWeight: '600' },
  chipMe: { backgroundColor: c.text, borderColor: c.gold },
  dotPicked: { borderColor: c.text, borderWidth: 3 },
  dotLifted: { borderColor: c.gold, borderWidth: 3, transform: [{ scale: 1.25 }] },
  nodeText: { color: c.text, fontSize: 13, marginTop: 2, textShadowColor: c.bg, textShadowRadius: 3 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '48%', backgroundColor: c.panel, borderTopColor: c.line, borderTopWidth: 1, borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  sheetBody: { padding: 16, paddingBottom: 34, gap: 9 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { flex: 1, color: c.text, fontSize: 20, fontWeight: '600', paddingVertical: 2 },
  close: { borderColor: c.line, borderWidth: 1, borderRadius: 999, width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  h2: { color: c.muted, fontSize: 11, letterSpacing: 1, textTransform: 'uppercase', marginTop: 8 },
  hint: { color: c.muted, fontSize: 13, padding: 2 },
  fact: { color: c.text, fontSize: 14, lineHeight: 20 },
  factSrc: { color: c.muted },
  private: { color: c.clay, fontSize: 11 },
  link: { color: c.lapis, textDecorationLine: 'underline' },
  find: { paddingHorizontal: 14, paddingTop: 10 },
  findInput: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14, color: c.text, fontSize: 14 },
  over: { position: 'absolute', left: 10, right: 10, top: 0, maxHeight: '70%', backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14 },
  list: { bottom: 10, maxHeight: undefined },
  listName: { flexShrink: 1 },
  overBody: { padding: 12, gap: 10 },
  foundRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  foundDot: { width: 10, height: 10, borderRadius: 5 },
  dupe: { gap: 6, paddingTop: 8, borderTopColor: c.line, borderTopWidth: 1 },
  box: { borderColor: c.line, borderWidth: 1, borderRadius: 12, padding: 10, gap: 7 },
  rel: { flexDirection: 'row', gap: 2 },
  relName: { borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  relWhy: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4, paddingHorizontal: 8 },
});
