import { ApiError, MODEL_KINDS, modelLabel, modelPrice, modelVendor, type Client, type ModelChoices, type ModelKind, type ModelSettings, type TaskClass } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { COLUMN, useEdges } from './layout';
import { c, serif } from './screens';

// Models on the phone: the usual model for each class of message and the exceptions for a kind of work, the same
// choices as Me → Models on the web. A model is picked from a sheet that slides up, grouped by whose model it is.

const CLASSES: { id: TaskClass; label: string; when: string }[] = [
  { id: 'quick', label: 'Quick', when: 'for quick messages' },
  { id: 'general', label: 'General', when: 'for everyday messages' },
  { id: 'deep', label: 'Think hard', when: 'when thinking hard' },
];
const KIND_LABEL: Record<ModelKind, string> = { private: 'Private things', pictures: 'Pictures', code: 'Code', writing: 'Writing' };
const KIND_HINT: Record<ModelKind, string> = {
  private: 'a reply that carries your private memories or notes',
  pictures: 'a message with images attached',
  code: 'writing, fixing or explaining code',
  writing: 'drafting or polishing something you will send or publish',
};
const VENDORS = ['Anthropic', 'OpenAI', 'Google', 'On your server', 'Other'];

type Picking = { title: string; current: string | null; onPick: (model: string) => void };

export function Models({ api, onBack }: { api: Client; onBack: () => void }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [adding, setAdding] = useState<{ kind: ModelKind; taskClass: TaskClass } | null>(null);
  const edges = useEdges();

  useEffect(() => {
    api.models().then(setSettings, (err) => setError(text(err)));
  }, [api]);

  const save = (next: ModelChoices) => {
    setWorking(true);
    setError(null);
    api
      .setModels(next)
      .then(setSettings, (err) => setError(text(err)))
      .finally(() => setWorking(false));
  };

  const body = () => {
    if (!settings) return <Text style={s.hint}>{error ?? 'Loading…'}</Text>;
    const { server, chosen } = settings;
    // The usual model for a class. Choosing the one the server already gives takes the choice away again.
    const setUsual = (taskClass: TaskClass, model: string) => {
      const classes = { ...chosen.classes };
      if (model === server.classes[taskClass].model) delete classes[taskClass];
      else classes[taskClass] = { model, effort: server.classes[taskClass].effort };
      save({ ...chosen, classes });
    };
    const setRule = (kind: ModelKind, taskClass: TaskClass, model: string | null) => {
      const row = { ...chosen.kinds[kind] };
      if (model === null) delete row[taskClass];
      else row[taskClass] = { model, effort: server.classes[taskClass].effort };
      save({ ...chosen, kinds: { ...chosen.kinds, [kind]: row } });
    };
    const rules = MODEL_KINDS.flatMap((kind) =>
      CLASSES.flatMap((cls) => {
        const mine = chosen.kinds[kind]?.[cls.id];
        const theirs = server.kinds[kind]?.[cls.id];
        return mine ? [{ kind, cls, model: mine.model, mine: true }] : theirs ? [{ kind, cls, model: theirs.model, mine: false }] : [];
      }),
    );
    const anyChoice = Object.keys(chosen.classes).length > 0 || MODEL_KINDS.some((k) => Object.keys(chosen.kinds[k] ?? {}).length > 0);
    return (
      <>
        <Text style={s.hint}>Each message is sorted into quick, general or think hard, and the model you pick here answers it. Prices are per million tokens.</Text>
        {CLASSES.map((cls) => {
          const model = chosen.classes[cls.id]?.model ?? server.classes[cls.id].model;
          return (
            <Pressable key={cls.id} style={s.row} disabled={working} onPress={() => setPicking({ title: cls.label, current: model, onPick: (m) => setUsual(cls.id, m) })} accessibilityRole="button" accessibilityLabel={`${cls.label}: ${modelLabel(model)}`} accessibilityHint="Choose another model">
              <Text style={s.rowName}>{cls.label}</Text>
              <Text style={s.rowValue} numberOfLines={1}>{modelLabel(model)} ›</Text>
            </Pressable>
          );
        })}

        <Text style={s.head}>Exceptions</Text>
        {rules.length === 0 && !adding ? <Text style={s.hint}>None. Every kind of work uses the three models above.</Text> : null}
        {rules.map((r) => (
          <View key={`${r.kind}-${r.cls.id}`} style={s.rule}>
            <Text style={s.ruleText}>
              <Text style={s.strong}>{KIND_LABEL[r.kind]}</Text>, {r.cls.when}: {modelLabel(r.model)}
              {r.mine ? '' : ' · set on the server'}
            </Text>
            {r.mine ? (
              <Pressable style={[s.chip, s.small]} disabled={working} onPress={() => setRule(r.kind, r.cls.id, null)} accessibilityRole="button" accessibilityLabel={`Remove the exception for ${KIND_LABEL[r.kind]}, ${r.cls.when}`}>
                <Text style={s.chipText}>Remove</Text>
              </Pressable>
            ) : null}
          </View>
        ))}

        {adding ? (
          <View style={s.card}>
            <Text style={s.label}>Kind of work</Text>
            <View style={s.chips}>
              {MODEL_KINDS.map((k) => (
                <Pressable key={k} style={[s.chip, s.small, adding.kind === k && s.gold]} onPress={() => setAdding({ ...adding, kind: k })} accessibilityRole="radio" accessibilityState={{ selected: adding.kind === k }}>
                  <Text style={[s.chipText, adding.kind === k && s.goldText]}>{KIND_LABEL[k]}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={s.hint}>{KIND_LABEL[adding.kind]}: {KIND_HINT[adding.kind]}.</Text>
            <Text style={s.label}>When</Text>
            <View style={s.chips}>
              {CLASSES.map((cls) => (
                <Pressable key={cls.id} style={[s.chip, s.small, adding.taskClass === cls.id && s.gold]} onPress={() => setAdding({ ...adding, taskClass: cls.id })} accessibilityRole="radio" accessibilityState={{ selected: adding.taskClass === cls.id }}>
                  <Text style={[s.chipText, adding.taskClass === cls.id && s.goldText]}>{cls.label}</Text>
                </Pressable>
              ))}
            </View>
            <View style={s.chips}>
              <Pressable
                style={[s.chip, s.gold]}
                disabled={working}
                onPress={() =>
                  setPicking({
                    title: `${KIND_LABEL[adding.kind]}, ${CLASSES.find((x) => x.id === adding.taskClass)!.when}`,
                    current: chosen.kinds[adding.kind]?.[adding.taskClass]?.model ?? null,
                    onPick: (m) => {
                      setRule(adding.kind, adding.taskClass, m);
                      setAdding(null);
                    },
                  })
                }
                accessibilityRole="button"
              >
                <Text style={[s.chipText, s.goldText]}>Choose the model</Text>
              </Pressable>
              <Pressable style={s.chip} onPress={() => setAdding(null)} accessibilityRole="button">
                <Text style={s.chipText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable style={[s.chip, s.dashed]} disabled={working} onPress={() => setAdding({ kind: 'code', taskClass: 'deep' })} accessibilityRole="button">
            <Text style={s.chipText}>Add an exception</Text>
          </Pressable>
        )}
        <Text style={s.hint}>Private things come first: a reply that carries them uses the model chosen for private things, whatever else is in the message.</Text>
        {anyChoice ? (
          <Pressable style={[s.chip, s.wide]} disabled={working} onPress={() => save({ classes: {}, kinds: {} })} accessibilityRole="button" accessibilityHint="Puts the server's own settings back in force">
            <Text style={s.chipText}>Reset all</Text>
          </Pressable>
        ) : null}
        {error ? <Text style={s.error}>{error}</Text> : null}
      </>
    );
  };

  const groups = VENDORS.map((vendor) => ({ vendor, models: (settings?.available ?? []).filter((m) => modelVendor(m.id) === vendor) })).filter((g) => g.models.length > 0);

  return (
    <View style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]}>
      <View style={s.bar}>
        <Pressable onPress={onBack} style={s.chip} accessibilityRole="button" accessibilityLabel="Back to your day">
          <Text style={s.chipText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title}>Models</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]}>{body()}</ScrollView>

      <Modal visible={picking !== null} transparent animationType="slide" onRequestClose={() => setPicking(null)} supportedOrientations={['portrait', 'landscape']}>
        <View style={s.veil}>
          <Pressable style={s.away} onPress={() => setPicking(null)} accessibilityRole="button" accessibilityLabel="Close without choosing" />
          <View style={[s.sheet, { paddingBottom: 12 + edges.bottom }]} accessibilityViewIsModal>
            <View style={s.sheetBar}>
              <Text style={s.head} numberOfLines={2}>{picking?.title}</Text>
              <Pressable style={[s.chip, s.small]} onPress={() => setPicking(null)} accessibilityRole="button">
                <Text style={s.chipText}>Close</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={s.sheetBody}>
              {groups.map((g) => (
                <View key={g.vendor} style={s.group}>
                  <Text style={s.label}>{g.vendor}</Text>
                  {g.models.map((m) => {
                    const on = picking?.current === m.id;
                    return (
                      <Pressable
                        key={m.id}
                        style={[s.option, on && s.optionOn]}
                        onPress={() => {
                          picking?.onPick(m.id);
                          setPicking(null);
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={[s.optionName, on && s.optionNameOn]}>{on ? '✓ ' : ''}{modelLabel(m.id).replace(/ \(local\)$/, '')}</Text>
                        <Text style={s.optionPrice}>{modelPrice(m)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { color: c.text, fontSize: 20, fontFamily: serif },
  body: { padding: 16, gap: 12, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  head: { color: c.text, fontSize: 17, fontFamily: serif, flexShrink: 1 },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  label: { color: c.muted, fontSize: 12 },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, paddingVertical: 14, paddingHorizontal: 14 },
  rowName: { color: c.text, fontSize: 15 },
  rowValue: { color: c.gold, fontSize: 14, flexShrink: 1, textAlign: 'right' },
  rule: { flexDirection: 'row', alignItems: 'center', gap: 10, borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  ruleText: { color: c.text, fontSize: 14, lineHeight: 20, flex: 1 },
  strong: { fontWeight: '600' },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  small: { paddingVertical: 6, paddingHorizontal: 12 },
  wide: { alignSelf: 'flex-start' },
  dashed: { alignSelf: 'flex-start', borderStyle: 'dashed' },
  chipText: { color: c.text, fontSize: 13 },
  gold: { backgroundColor: c.gold, borderColor: c.gold },
  goldText: { color: '#1b1206', fontWeight: '600' },
  veil: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  away: { flex: 1 },
  sheet: { maxHeight: '75%', width: '100%', maxWidth: COLUMN, alignSelf: 'center', backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 14 },
  sheetBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, paddingBottom: 10 },
  sheetBody: { paddingHorizontal: 16, paddingBottom: 8, gap: 14 },
  group: { gap: 6 },
  option: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, gap: 2 },
  optionOn: { borderColor: c.gold },
  optionName: { color: c.text, fontSize: 15 },
  optionNameOn: { color: c.gold, fontWeight: '600' },
  optionPrice: { color: c.muted, fontSize: 12 },
});
