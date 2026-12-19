import { ApiError, ROUTINE_LIMITS, routineKind, routineWhen, type Allowance, type Client, type Routine } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEdges } from './layout';
import { c, serif, WhenPicker, type When } from './screens';

// Routines on the phone: see them, pause them, run one now, change when it runs, delete it, and add a new one.
// She can also be asked for one in the conversation, and a finished errand can be repeated from its card.

const WEB: { value: boolean | null; label: string }[] = [
  { value: null, label: 'As it needs' },
  { value: true, label: 'The web' },
  { value: false, label: 'My things' },
];

const ago = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? `today at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
};

export function Routines({ api, onBack }: { api: Client; onBack: () => void }) {
  const [list, setList] = useState<Routine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [task, setTask] = useState('');
  const [when, setWhen] = useState<When>({ cadence: 'daily', weekday: null, at: '08:00' });
  const [web, setWeb] = useState<boolean | null>(null);

  // What she may do without asking: shown here because this is where the phone keeps what she does on her own.
  const [allowed, setAllowed] = useState<Allowance[] | null>(null);

  useEffect(() => {
    api.routines().then(setList, (err) => setError(text(err)));
    api.allowances().then(setAllowed, () => setAllowed([]));
  }, [api]);
  const askAgain = (a: Allowance) => {
    setBusy(a.id);
    setError(null);
    api
      .deleteAllowance(a.id)
      .then(() => setAllowed((all) => (all ?? []).filter((x) => x.id !== a.id)), (err) => setError(text(err)))
      .finally(() => setBusy(null));
  };

  const act = (id: string, work: Promise<Routine>, done?: string) => {
    setBusy(id);
    setError(null);
    setNote(null);
    work
      .then(
        (next) => {
          setList((all) => (all ?? []).map((r) => (r.id === next.id ? next : r)));
          if (done) setNote(done);
        },
        (err) => setError(text(err)),
      )
      .finally(() => setBusy(null));
  };
  const add = () => {
    if (!task.trim()) return;
    setBusy('new');
    setError(null);
    setNote(null);
    api
      .addRoutine({ text: task.trim(), ...when, web })
      .then(
        (made) => {
          setList((all) => [...(all ?? []), made]);
          setTask('');
        },
        (err) => setError(text(err)),
      )
      .finally(() => setBusy(null));
  };
  const remove = (r: Routine) =>
    Alert.alert('Delete this routine?', 'What it has already written stays in its conversation.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setBusy(r.id);
          api
            .deleteRoutine(r.id)
            .then(() => setList((all) => (all ?? []).filter((x) => x.id !== r.id)), (err) => setError(text(err)))
            .finally(() => setBusy(null));
        },
      },
    ]);

  const edges = useEdges();
  const full = (list?.length ?? 0) >= ROUTINE_LIMITS.count;
  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.bar}>
        <Pressable onPress={onBack} style={s.chip} accessibilityRole="button" accessibilityLabel="Back to the menu">
          <Text style={s.chipText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title}>Routines</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]} keyboardShouldPersistTaps="handled">
        <Text style={s.hint}>Things I do again and again at a set time. Each run is an errand: it reads the web or works with your own things, changes nothing without your say, and counts against your budget.</Text>
        {error ? <Text style={s.error}>{error}</Text> : null}
        {note ? <Text style={s.hint}>{note}</Text> : null}
        {list === null ? (
          <Text style={s.hint}>{error ? '' : 'Loading…'}</Text>
        ) : list.length === 0 ? (
          <Text style={s.hint}>No routines yet. Add your first one below.</Text>
        ) : (
          list.map((r) => (
            <View key={r.id} style={s.card}>
              <Text style={[s.name, !r.enabled && { color: c.muted }]}>{r.text}</Text>
              <Text style={s.hint}>
                {routineWhen(r)} · {routineKind(r.web)}
                {r.lastRunAt ? ` · last ran ${ago(r.lastRunAt)}` : ' · has not run yet'}
                {r.enabled ? '' : ' · paused'}
              </Text>
              {r.problem ? <Text style={s.error}>{r.problem}</Text> : null}
              {editing === r.id ? <WhenPicker value={r} disabled={busy === r.id} onChange={(next) => act(r.id, api.setRoutine(r.id, next))} /> : null}
              <View style={s.row}>
                <Pressable style={[s.chip, s.small, busy === r.id && s.dim]} disabled={busy === r.id} onPress={() => act(r.id, api.setRoutine(r.id, { enabled: !r.enabled }))} accessibilityRole="button">
                  <Text style={s.chipText}>{r.enabled ? 'Pause' : 'Resume'}</Text>
                </Pressable>
                <Pressable style={[s.chip, s.small, busy === r.id && s.dim]} disabled={busy === r.id} onPress={() => act(r.id, api.runRoutine(r.id), 'Started. The result will be in its conversation.')} accessibilityRole="button">
                  <Text style={s.chipText}>Run now</Text>
                </Pressable>
                <Pressable style={[s.chip, s.small, editing === r.id && s.on]} onPress={() => setEditing(editing === r.id ? null : r.id)} accessibilityRole="button">
                  <Text style={[s.chipText, editing === r.id && s.onText]}>{editing === r.id ? 'Done' : 'Change'}</Text>
                </Pressable>
                <Pressable style={[s.chip, s.small, { borderColor: c.clay }, busy === r.id && s.dim]} disabled={busy === r.id} onPress={() => remove(r)} accessibilityRole="button">
                  <Text style={[s.chipText, { color: c.clay }]}>Delete</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
        <Text style={s.head}>New routine</Text>
        {full ? (
          <Text style={s.hint}>You have {ROUTINE_LIMITS.count} routines, which is the most I keep. Delete one to add another.</Text>
        ) : (
          <View style={s.card}>
            <TextInput style={s.input} value={task} onChangeText={setTask} placeholder="Check the forecast and tell me if it will rain" placeholderTextColor={c.muted} multiline maxLength={ROUTINE_LIMITS.text} accessibilityLabel="What to do each time" />
            <WhenPicker value={when} onChange={setWhen} />
            <View style={s.row}>
              <Text style={s.hint}>Uses</Text>
              {WEB.map((k) => (
                <Pressable key={k.label} style={[s.chip, s.small, web === k.value && s.on]} onPress={() => setWeb(k.value)} accessibilityRole="radio" accessibilityState={{ checked: web === k.value }}>
                  <Text style={[s.chipText, web === k.value && s.onText]}>{k.label}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={[s.chip, s.gold, { alignSelf: 'flex-start' }, (busy === 'new' || !task.trim()) && s.dim]} disabled={busy === 'new' || !task.trim()} onPress={add} accessibilityRole="button">
              <Text style={[s.chipText, s.goldText]}>{busy === 'new' ? 'Adding…' : 'Add routine'}</Text>
            </Pressable>
          </View>
        )}
        <Text style={s.head}>Without asking</Text>
        <Text style={s.hint}>
          What I may do straight away when you ask, with no card to confirm. Each one comes from a card where you pressed “and stop asking”. I always ask before sending mail, moving anything to Trash, archiving a card, saving a skill, or running a tool that can destroy something. None
          of this applies to errands or routines, and one I have not used for 90 days lapses.
        </Text>
        {allowed === null ? null : allowed.length === 0 ? (
          <Text style={s.hint}>Nothing yet: I ask before every change.</Text>
        ) : (
          allowed.map((a) => (
            <View key={a.id} style={s.card}>
              <Text style={s.name}>{a.label}</Text>
              <Text style={s.hint}>
                {a.uses === 0 ? 'Not used yet' : `Used ${a.uses} ${a.uses === 1 ? 'time' : 'times'}`} · lapses {new Date(a.lapsesAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} if unused
              </Text>
              <View style={s.row}>
                <Pressable style={[s.chip, s.small, busy === a.id && s.dim]} disabled={busy === a.id} onPress={() => askAgain(a)} accessibilityRole="button">
                  <Text style={s.chipText}>Ask me again</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { color: c.text, fontSize: 20, fontFamily: serif },
  body: { padding: 16, gap: 12, paddingBottom: 48 },
  head: { color: c.text, fontSize: 17, fontFamily: serif, marginTop: 6 },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  name: { color: c.text, fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  small: { paddingVertical: 6, paddingHorizontal: 12 },
  chipText: { color: c.text, fontSize: 13 },
  on: { backgroundColor: c.text, borderColor: c.text },
  onText: { color: '#111', fontWeight: '600' },
  gold: { backgroundColor: c.gold, borderColor: c.gold },
  goldText: { color: '#1b1206', fontWeight: '600' },
  dim: { opacity: 0.55 },
  input: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 12, padding: 12, color: c.text, fontSize: 15, minHeight: 64, textAlignVertical: 'top' },
});
