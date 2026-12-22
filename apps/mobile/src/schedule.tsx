import { ApiError, type Client, type ScheduleItem } from '@ai-assist/core';
import { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useEdges } from './layout';
import { c } from './screens';
import type { TaskControls } from './tasks';

// The week on the phone: one day after another, each with what the calendar and the other connected sources hold
// for it and the tasks due then, in the order they come. The web app's Schedule has more (the string view, changing
// an event); here it is for reading, and for getting to the thing itself.

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** A calendar day as its own key, in the phone's time zone. */
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

/** Monday of the week `offset` weeks from this one, at midnight. */
function weekStart(offset: number): Date {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) + offset * 7);
  return monday;
}

type Entry = { id: string; day: string; /** Minutes into the day; -1 for something that has no time. */ at: number; when: string; title: string; detail: string; tone: string; done: boolean; late: boolean; url: string | null; task: boolean };

const TONE: Record<ScheduleItem['kind'], string> = { event: c.lapis, card: c.gold, note: c.muted, email: c.clay };

export function Schedule({ api, tasks, onBack, onOpenTasks }: { api: Client; tasks: TaskControls; onBack: () => void; onOpenTasks: () => void }) {
  const edges = useEdges();
  const [week, setWeek] = useState(0);
  const [items, setItems] = useState<ScheduleItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const days = useMemo(() => {
    const start = weekStart(week);
    return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [week]);
  const first = days[0]!;
  const last = days[6]!;

  useEffect(() => {
    let on = true;
    setItems(null);
    setError(null);
    api.schedule(first, new Date(last.getTime() + DAY_MS)).then(
      (list) => on && setItems(list),
      (err) => on && setError(text(err)),
    );
    return () => {
      on = false;
    };
  }, [api, first, last]);

  const reloadTasks = tasks.reload;
  useEffect(reloadTasks, [reloadTasks]);

  const byDay = useMemo(() => {
    const now = Date.now();
    const all: Entry[] = [];
    for (const it of items ?? []) {
      const start = new Date(it.dueAt);
      const timed = !it.allDay;
      const end = it.endAt ? new Date(it.endAt) : null;
      all.push({
        id: it.id,
        day: it.allDay && it.day ? it.day : keyOf(start),
        at: timed ? start.getHours() * 60 + start.getMinutes() : -1,
        when: timed ? (end && end.getTime() > start.getTime() ? `${clock(start)} to ${clock(end)}` : clock(start)) : it.kind === 'event' ? 'All day' : 'Due',
        title: it.title,
        detail: [it.source, it.place, it.sensitivity === 'private' ? 'private' : ''].filter(Boolean).join(' · '),
        tone: TONE[it.kind],
        done: it.done,
        late: false,
        url: it.url,
        task: false,
      });
    }
    for (const t of tasks.open ?? []) {
      if (!t.dueAt) continue;
      const due = new Date(t.dueAt);
      all.push({
        id: `task:${t.id}`,
        day: keyOf(due),
        at: t.allDay ? -1 : due.getHours() * 60 + due.getMinutes(),
        when: t.allDay ? 'Due' : clock(due),
        title: t.text,
        detail: ['Your task list', t.repeat !== 'none' ? `repeats ${t.repeat}` : '', t.sensitivity === 'private' ? 'private' : ''].filter(Boolean).join(' · '),
        tone: c.ok,
        done: false,
        late: t.allDay ? due.getTime() + DAY_MS < now : due.getTime() < now,
        url: null,
        task: true,
      });
    }
    const map = new Map<string, Entry[]>();
    for (const e of all.sort((a, b) => a.at - b.at)) map.set(e.day, [...(map.get(e.day) ?? []), e]);
    return map;
  }, [items, tasks.open]);

  const today = keyOf(new Date());
  const range = `${first.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;

  return (
    <View style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]}>
      <View style={s.bar}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={s.back}>‹</Text>
        </Pressable>
        <Text style={s.title} accessibilityRole="header">
          Schedule
        </Text>
        {week !== 0 ? (
          <Pressable style={s.chip} onPress={() => setWeek(0)} accessibilityRole="button">
            <Text style={s.chipText}>This week</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={s.nav}>
        <Pressable style={s.step} onPress={() => setWeek((w) => w - 1)} accessibilityRole="button" accessibilityLabel="Earlier week">
          <Text style={s.stepText}>‹</Text>
        </Pressable>
        <Text style={s.range} accessibilityLiveRegion="polite">
          {range}
        </Text>
        <Pressable style={s.step} onPress={() => setWeek((w) => w + 1)} accessibilityRole="button" accessibilityLabel="Later week">
          <Text style={s.stepText}>›</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]}>
        {error ? (
          <Text style={s.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        {items === null && !error ? <Text style={s.hint}>Reading your week…</Text> : null}
        {days.map((d) => {
          const key = keyOf(d);
          const list = byDay.get(key) ?? [];
          const isToday = key === today;
          const past = key < today;
          return (
            <View key={key} style={[s.section, past && s.past]}>
              <Text style={[s.day, isToday && s.dayToday]} accessibilityRole="header">
                {d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}
                {isToday ? ' · Today' : ''}
              </Text>
              {list.length === 0 ? (
                <Text style={s.hint}>{items === null ? ' ' : 'Nothing planned'}</Text>
              ) : (
                <View style={s.card}>
                  {list.map((e, i) => {
                    const go = e.task ? onOpenTasks : e.url ? () => void Linking.openURL(e.url!).catch(() => {}) : undefined;
                    return (
                      <Pressable key={e.id} style={[s.row, i > 0 && s.rowNext]} disabled={!go} onPress={go} accessibilityRole={go ? 'button' : undefined} accessibilityLabel={`${e.when}, ${e.title}${e.done ? ', done' : ''}${e.late ? ', overdue' : ''}`} accessibilityHint={e.task ? 'Opens your tasks' : e.url ? 'Opens it in its own app' : undefined}>
                        <Text style={[s.when, e.late && s.late]}>{e.late ? 'Overdue' : e.when}</Text>
                        <View style={[s.dot, { backgroundColor: e.tone }]} />
                        <View style={s.grow}>
                          <Text style={[s.text, e.done && s.struck]}>{e.title}</Text>
                          {e.detail ? (
                            <Text style={s.hint} numberOfLines={1}>
                              {e.detail}
                            </Text>
                          ) : null}
                        </View>
                        {go ? <Text style={s.go}>›</Text> : null}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 8 },
  back: { color: c.muted, fontSize: 28, lineHeight: 32, minWidth: 28 },
  title: { flex: 1, color: c.text, fontSize: 20, fontWeight: '600' },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 10, minHeight: 40, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  chipText: { color: c.text, fontSize: 13 },
  nav: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 8, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  step: { width: 44, height: 44, borderColor: c.line, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: c.text, fontSize: 22, lineHeight: 26 },
  range: { flex: 1, textAlign: 'center', color: c.text, fontSize: 15, fontWeight: '600' },
  body: { padding: 16, gap: 16 },
  section: { gap: 8 },
  past: { opacity: 0.6 },
  day: { color: c.muted, fontSize: 13, fontWeight: '600' },
  dayToday: { color: c.gold },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 9, paddingHorizontal: 14 },
  rowNext: { borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth },
  when: { width: 74, color: c.muted, fontSize: 13 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  grow: { flex: 1, gap: 1 },
  text: { color: c.text, fontSize: 15, lineHeight: 21 },
  struck: { color: c.muted, textDecorationLine: 'line-through' },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  late: { color: c.clay },
  go: { color: c.muted, fontSize: 22 },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
});
