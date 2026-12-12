import { ApiError, type Client, type Task, type TasksPage } from '@ai-assist/core';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEdges } from './layout';
import { c, serif } from './screens';

// Her task list on the phone: see what is due, tick things off, add one by its words, drop one, and bring a finished
// one back. A day, a time, a reminder or a repeat is set by telling her ("remind me Friday at 9") or in the web app.

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** When a task is due, in a few words: "Fri 9:00 AM", "Dec 4", "Today". The same wording as the web app. */
export function dueText(t: Task, now = new Date()): string {
  if (!t.dueAt) return t.remindAt ? `remind ${new Date(t.remindAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '';
  const d = new Date(t.dueAt);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return t.allDay ? day : `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/** Past its time: a timed task once the time has gone, a day once the day is over. */
export const isLate = (t: Task, now = new Date()) => Boolean(t.dueAt) && (t.allDay ? startOfDay(new Date(t.dueAt!)) < startOfDay(now) : new Date(t.dueAt!).getTime() < now.getTime());
const isToday = (t: Task, now: Date) => Boolean(t.dueAt) && startOfDay(new Date(t.dueAt!)) === startOfDay(now);

const metaLine = (t: Task, now: Date) =>
  [dueText(t, now), t.repeat !== 'none' ? t.repeat : '', t.dueAt || t.remindAt ? (t.remindAt ? '' : 'no reminder') : '', t.sensitivity === 'private' ? 'private' : ''].filter(Boolean).join(' · ');

const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

export interface TaskControls {
  /** Open tasks. Null until they have been read once. */
  open: Task[] | null;
  error: string | null;
  working: boolean;
  reload: () => void;
  /** Runs a change that answers with the open list. Resolves true when it went through. */
  run: (work: Promise<TasksPage>) => Promise<boolean>;
}

/** The open list, read once and kept by whoever shows it: the line on the first screen and the list itself. */
export function useTasks(api: Client): TaskControls {
  const [open, setOpen] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const reload = useCallback(() => {
    api.tasks().then(
      (page) => {
        setOpen(page.tasks);
        setError(null);
      },
      (err) => setError(text(err)),
    );
  }, [api]);
  useEffect(reload, [reload]);
  const run = useCallback((work: Promise<TasksPage>) => {
    setWorking(true);
    setError(null);
    return work
      .then(
        (page) => {
          setOpen(page.tasks);
          return true;
        },
        (err) => {
          setError(text(err));
          return false;
        },
      )
      .finally(() => setWorking(false));
  }, []);
  return { open, error, working, reload, run };
}

/** What the first screen says about the list in one line: the next thing due, and how much else today holds. */
export function tasksSummary(open: Task[], now = new Date()): { title: string; detail: string; late: boolean } {
  const dated = open.filter((t) => t.dueAt).sort((a, b) => new Date(a.dueAt!).getTime() - new Date(b.dueAt!).getTime());
  const due = dated.filter((t) => isLate(t, now) || isToday(t, now));
  const next = due[0];
  if (!next) return { title: 'Tasks', detail: open.length === 0 ? 'Nothing on your list' : `Nothing due today · ${open.length} open`, late: false };
  const late = isLate(next, now);
  const more = due.length - 1;
  return { title: next.sensitivity === 'private' ? 'A private task' : next.text, detail: [late ? `Overdue · ${dueText(next, now)}` : dueText(next, now), more > 0 ? `${more} more today` : ''].filter(Boolean).join(' · '), late };
}

export function Tasks({ api, tasks, onBack }: { api: Client; tasks: TaskControls; onBack: () => void }) {
  const [showDone, setShowDone] = useState(false);
  const [done, setDone] = useState<Task[] | null>(null);
  const [draft, setDraft] = useState('');
  const { open, error, working, run, reload } = tasks;
  const now = new Date();

  useEffect(reload, [reload]);
  useEffect(() => {
    if (!showDone) return;
    setDone(null);
    api.tasks('done').then((page) => setDone(page.tasks), () => setDone([]));
  }, [api, showDone]);

  const add = () => {
    const words = draft.trim();
    if (!words) return;
    void run(api.addTask({ text: words })).then((ok) => ok && setDraft(''));
  };
  const more = (t: Task) =>
    Alert.alert(t.text, metaLine(t, now) || 'No date', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Drop it', style: 'destructive', onPress: () => void run(api.setTask(t.id, { state: 'dropped' })) },
    ]);
  const reopen = (t: Task) =>
    void run(api.setTask(t.id, { state: 'open' })).then((ok) => {
      if (ok) setDone((list) => list?.filter((d) => d.id !== t.id) ?? null);
    });

  const edges = useEdges();
  const list = open ?? [];
  const groups: [string, Task[]][] = [
    ['Overdue', list.filter((t) => isLate(t, now))],
    ['Today', list.filter((t) => !isLate(t, now) && isToday(t, now))],
    ['Coming up', list.filter((t) => t.dueAt && !isLate(t, now) && !isToday(t, now))],
    ['No date', list.filter((t) => !t.dueAt)],
  ];

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.bar}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={s.back}>‹ Back</Text>
        </Pressable>
        <Text style={s.title}>Tasks</Text>
        <Pressable style={[s.chip, showDone && s.chipOn]} onPress={() => setShowDone((v) => !v)} accessibilityRole="button" accessibilityState={{ selected: showDone }} accessibilityLabel="Show finished tasks">
          <Text style={[s.chipText, showDone && s.chipOnText]}>Done</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={[s.body, showDone && { paddingBottom: 24 + edges.bottom }]} keyboardShouldPersistTaps="handled">
        {error ? <Text style={s.error}>{error}</Text> : null}
        {showDone ? (
          <>
            {done === null ? <Text style={s.hint}>Reading what you finished…</Text> : null}
            {done?.length === 0 ? <Text style={s.hint}>Nothing finished or dropped yet.</Text> : null}
            {done?.map((t) => (
              <View key={t.id} style={s.row}>
                <View style={s.rowText}>
                  <Text style={[s.text, s.struck]}>{t.text}</Text>
                  <Text style={s.hint}>{t.state === 'dropped' ? 'Dropped' : 'Done'}</Text>
                </View>
                <Pressable style={s.chip} disabled={working} onPress={() => reopen(t)} accessibilityRole="button" accessibilityLabel={`Bring back: ${t.text}`}>
                  <Text style={s.chipText}>Bring back</Text>
                </Pressable>
              </View>
            ))}
          </>
        ) : (
          <>
            {open === null && !error ? <Text style={s.hint}>Reading your tasks…</Text> : null}
            {open !== null && list.length === 0 ? <Text style={s.hint}>Nothing on your list. Add one below, or tell her: “remind me to call the bank Friday at 9”.</Text> : null}
            {groups.map(([name, items]) =>
              items.length === 0 ? null : (
                <View key={name}>
                  <Text style={[s.group, name === 'Overdue' && s.late]}>
                    {name} · {items.length}
                  </Text>
                  {items.map((t) => (
                    <View key={t.id} style={s.row}>
                      <Pressable style={s.tick} disabled={working} onPress={() => void run(api.setTask(t.id, { state: 'done' }))} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Mark done: ${t.text}`} />
                      <Pressable style={s.rowText} onPress={() => more(t)} accessibilityRole="button" accessibilityHint="Shows more you can do with it">
                        <Text style={s.text}>{t.text}</Text>
                        {metaLine(t, now) ? <Text style={[s.hint, isLate(t, now) && s.late]}>{metaLine(t, now)}</Text> : null}
                      </Pressable>
                    </View>
                  ))}
                </View>
              ),
            )}
          </>
        )}
      </ScrollView>
      {showDone ? null : (
        <View style={[s.add, { paddingBottom: edges.bottom }]}>
          <TextInput style={s.input} value={draft} onChangeText={setDraft} placeholder="Add a task" placeholderTextColor={c.muted} maxLength={500} returnKeyType="done" onSubmitEditing={add} accessibilityLabel="A new task" />
          <Pressable style={[s.addBtn, (working || !draft.trim()) && s.dim]} disabled={working || !draft.trim()} onPress={add} accessibilityRole="button">
            <Text style={s.addText}>Add</Text>
          </Pressable>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { color: c.gold, fontSize: 15, minWidth: 64 },
  title: { color: c.text, fontSize: 20, fontFamily: serif },
  body: { padding: 16, gap: 12, paddingBottom: 24 },
  group: { color: c.muted, fontSize: 12, letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 11, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, gap: 2 },
  tick: { width: 24, height: 24, borderRadius: 12, borderColor: c.muted, borderWidth: 1.5, marginTop: 1 },
  text: { color: c.text, fontSize: 16, lineHeight: 22 },
  struck: { color: c.muted, textDecorationLine: 'line-through' },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  late: { color: c.clay },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12, minWidth: 64, alignItems: 'center' },
  chipOn: { backgroundColor: c.gold, borderColor: c.gold },
  chipText: { color: c.text, fontSize: 13 },
  chipOnText: { color: '#1b1206', fontWeight: '600' },
  add: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 8, borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 10, color: c.text, fontSize: 16 },
  addBtn: { backgroundColor: c.gold, borderRadius: 999, paddingVertical: 11, paddingHorizontal: 18 },
  addText: { color: '#1b1206', fontWeight: '600' },
  dim: { opacity: 0.5 },
});
