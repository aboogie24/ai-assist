import { ApiError, readSkillsFile, skillFile, skillsFile, type Client, type SkillEntry, type SkillsPage } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useEdges } from './layout';
import { c, serif } from './screens';

// Skills on the phone: see them, switch them on and off, send them out through the share sheet, and bring them in by
// pasting a skills file or a SKILL.md. Writing and editing a skill is still done in the web app.

type Incoming = { skills: SkillEntry[]; problems: string[]; replace: boolean };
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

export function Skills({ api, onBack }: { api: Client; onBack: () => void }) {
  const [page, setPage] = useState<SkillsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [seen, setSeen] = useState<string | null>(null);

  useEffect(() => {
    api.skills().then(setPage, (err) => setError(text(err)));
  }, [api]);

  const run = (work: Promise<SkillsPage>) => {
    setWorking(true);
    setError(null);
    work.then(setPage, (err) => setError(text(err))).finally(() => setWorking(false));
  };
  // The share sheet is where a file goes: Save to Files, AirDrop, Notes, a message to yourself.
  const send = (title: string, message: string) => {
    setNote(null);
    Share.share({ title, message }).catch((err) => setError(text(err)));
  };
  const read = () => {
    setError(null);
    setNote(null);
    const found = readSkillsFile(pasted);
    if (found.skills.length === 0) return setError(found.problems.join(' '));
    setIncoming({ ...found, replace: false });
    setPasting(false);
  };
  const cancel = () => {
    setIncoming(null);
    setPasting(false);
    setPasted('');
    setSeen(null);
    setError(null);
  };

  const mine = new Set(page?.skills.map((k) => k.name) ?? []);
  const clashes = incoming ? incoming.skills.filter((k) => mine.has(k.name)).length : 0;
  const adding = incoming ? incoming.skills.length - clashes : 0;
  const changing = incoming ? adding + (incoming.replace ? clashes : 0) : 0;
  const room = page ? Math.max(0, page.limits.count - page.skills.length) : 0;
  const noRoom = adding > room;

  const bring = () => {
    if (!incoming || changing === 0 || noRoom) return;
    setWorking(true);
    setError(null);
    api
      .importSkills(incoming.skills, incoming.replace)
      .then(
        ({ imported, ...p }) => {
          setPage(p);
          cancel();
          const part = (n: number, word: string) => (n ? [`${n} ${word}`] : []);
          setNote(`Imported: ${[...part(imported.added.length, 'added'), ...part(imported.replaced.length, 'replaced'), ...part(imported.skipped.length, 'left as they were')].join(', ')}.`);
        },
        (err) => setError(text(err)),
      )
      .finally(() => setWorking(false));
  };

  const edges = useEdges();
  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.bar}>
        <Pressable onPress={onBack} style={s.chip} accessibilityRole="button" accessibilityLabel="Back to your day">
          <Text style={s.chipText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title}>Skills</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]} keyboardShouldPersistTaps="handled">
        {!page ? (
          <Text style={s.hint}>{error ?? 'Loading…'}</Text>
        ) : incoming ? (
          <>
            <Text style={s.head}>Import</Text>
            <Text style={s.hint}>Nothing is saved yet. A skill is instructions I will follow, so read what you import, above all if someone else wrote it. Tap one to read it.</Text>
            {incoming.skills.map((k) => {
              const clash = mine.has(k.name);
              return (
                <Pressable key={k.name} style={[s.card, clash && !incoming.replace && s.dim]} onPress={() => setSeen((v) => (v === k.name ? null : k.name))} accessibilityRole="button" accessibilityState={{ expanded: seen === k.name }}>
                  <Text style={s.name}>
                    /{k.name} <Text style={s.tag}>{clash ? (incoming.replace ? '· replaces yours' : '· you have this, skipped') : '· new'}{k.enabled ? '' : ' · off'}</Text>
                  </Text>
                  <Text style={s.hint}>{k.description}</Text>
                  {seen === k.name ? <Text style={s.text}>{k.body}</Text> : null}
                </Pressable>
              );
            })}
            {incoming.problems.map((p) => (
              <Text key={p} style={s.error}>{p}</Text>
            ))}
            {clashes > 0 ? (
              <Pressable style={[s.chip, s.wide, incoming.replace && s.gold]} onPress={() => setIncoming({ ...incoming, replace: !incoming.replace })} accessibilityRole="switch" accessibilityState={{ checked: incoming.replace }}>
                <Text style={[s.chipText, incoming.replace && s.goldText]}>{incoming.replace ? '✓ ' : ''}Replace the {clashes === 1 ? 'one' : clashes} I already have</Text>
              </Pressable>
            ) : null}
            {noRoom ? <Text style={s.error}>This would add {adding} and you have room for {room} more. Remove some first.</Text> : null}
            <View style={s.row}>
              <Pressable style={[s.chip, s.gold, (working || changing === 0 || noRoom) && s.dim]} disabled={working || changing === 0 || noRoom} onPress={bring} accessibilityRole="button">
                <Text style={[s.chipText, s.goldText]}>{working ? 'Importing…' : changing === 0 ? 'Nothing to import' : `Import ${changing} skill${changing === 1 ? '' : 's'}`}</Text>
              </Pressable>
              <Pressable style={s.chip} disabled={working} onPress={cancel} accessibilityRole="button">
                <Text style={s.chipText}>Cancel</Text>
              </Pressable>
            </View>
          </>
        ) : pasting ? (
          <>
            <Text style={s.head}>Import</Text>
            <Text style={s.hint}>Paste a skills file exported from here, or a single SKILL.md. I show you what is in it before anything is saved.</Text>
            <TextInput style={s.input} value={pasted} onChangeText={setPasted} multiline autoCapitalize="none" autoCorrect={false} spellCheck={false} placeholder="Hold here and choose Paste" placeholderTextColor={c.muted} accessibilityLabel="Skills file text" />
            <View style={s.row}>
              <Pressable style={[s.chip, s.gold, !pasted.trim() && s.dim]} disabled={!pasted.trim()} onPress={read} accessibilityRole="button">
                <Text style={[s.chipText, s.goldText]}>Read it</Text>
              </Pressable>
              <Pressable style={s.chip} onPress={cancel} accessibilityRole="button">
                <Text style={s.chipText}>Cancel</Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <Text style={s.hint}>Instructions for one kind of request each. Start a message with a slash and a name, like /plan-trip, to use one outright. Write and edit them in the web app, under Me.</Text>
            <View style={s.row}>
              <Pressable style={[s.chip, s.gold]} onPress={() => { setNote(null); setError(null); setPasting(true); }} accessibilityRole="button">
                <Text style={[s.chipText, s.goldText]}>Import…</Text>
              </Pressable>
              {page.skills.length > 0 ? (
                <Pressable style={s.chip} onPress={() => send('nefertiti-skills.json', skillsFile(page.skills))} accessibilityRole="button" accessibilityHint="Opens the share sheet with all your skills as one file">
                  <Text style={s.chipText}>Export all</Text>
                </Pressable>
              ) : null}
            </View>
            {note ? <Text style={s.ok}>{note}</Text> : null}
            {page.skills.length === 0 ? <Text style={s.hint}>No skills yet.</Text> : null}
            {page.skills.map((k) => (
              <View key={k.id} style={[s.card, !k.enabled && s.dim]}>
                <Pressable onPress={() => setOpen((v) => (v === k.id ? null : k.id))} accessibilityRole="button" accessibilityState={{ expanded: open === k.id }} accessibilityHint="Shows the instructions">
                  <Text style={s.name}>/{k.name}{k.enabled ? '' : <Text style={s.tag}> · off</Text>}</Text>
                  <Text style={s.hint}>{k.description}</Text>
                  {open === k.id ? <Text style={s.text}>{k.body}</Text> : null}
                </Pressable>
                <View style={s.row}>
                  <Pressable style={[s.chip, s.small, k.enabled && s.gold]} disabled={working} onPress={() => run(api.updateSkill(k.id, { enabled: !k.enabled }))} accessibilityRole="switch" accessibilityState={{ checked: k.enabled }} accessibilityLabel={`${k.name} is ${k.enabled ? 'on' : 'off'}`}>
                    <Text style={[s.chipText, k.enabled && s.goldText]}>{k.enabled ? 'On' : 'Off'}</Text>
                  </Pressable>
                  <Pressable style={[s.chip, s.small]} onPress={() => send(`${k.name}.md`, skillFile(k))} accessibilityRole="button" accessibilityHint="Opens the share sheet with this skill as a SKILL.md">
                    <Text style={s.chipText}>Export</Text>
                  </Pressable>
                  <Pressable
                    style={[s.chip, s.small]}
                    disabled={working}
                    onPress={() => Alert.alert(`Remove “${k.name}”?`, 'This cannot be undone.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => run(api.deleteSkill(k.id)) }])}
                    accessibilityRole="button"
                  >
                    <Text style={[s.chipText, { color: c.clay }]}>Remove</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </>
        )}
        {page && error ? <Text style={s.error}>{error}</Text> : null}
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
  head: { color: c.text, fontSize: 17, fontFamily: serif },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  text: { color: c.text, fontSize: 13, lineHeight: 19, marginTop: 8 },
  ok: { color: c.ok, fontSize: 13 },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  name: { color: c.gold, fontFamily: mono, fontSize: 14, fontWeight: '600', marginBottom: 2 },
  tag: { color: c.muted, fontFamily: Platform.select({ ios: 'System', default: 'sans-serif' }), fontWeight: '400', fontSize: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  wide: { alignSelf: 'flex-start' },
  small: { paddingVertical: 6, paddingHorizontal: 12 },
  chipText: { color: c.text, fontSize: 13 },
  gold: { backgroundColor: c.gold, borderColor: c.gold },
  goldText: { color: '#1b1206', fontWeight: '600' },
  dim: { opacity: 0.55 },
  input: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 12, padding: 12, color: c.text, fontFamily: mono, fontSize: 12, minHeight: 180, maxHeight: 320, textAlignVertical: 'top' },
});
