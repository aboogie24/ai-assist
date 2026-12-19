import { ApiError, type Board as BoardData, type BoardCard, type BoardCardPatch, type BoardsPage, type CheckItem, type Client } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLUMN, useEdges } from './layout';
import { c, serif } from './screens';

// The owner's own board on the phone: one list at a time, chosen with the chips on top. A card opens full screen,
// where it is edited and moved with "Move to". Lists are renamed, reordered and removed on the web.

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const dayAhead = (days: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
};

/** When a card is due, in a few words: "Today", "Fri", "Dec 4 9:00 AM". */
function dueText(card: { dueAt: string | null; allDay: boolean }, now = new Date()): string {
  if (!card.dueAt) return '';
  const d = new Date(card.dueAt);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return card.allDay ? day : `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}
const isLate = (card: BoardCard, now = new Date()) => Boolean(card.dueAt) && (card.allDay ? startOfDay(new Date(card.dueAt!)) < startOfDay(now) : new Date(card.dueAt!).getTime() < now.getTime());
const facts = (card: BoardCard) =>
  [card.checklist.length ? `${card.checklist.filter((x) => x.done).length} of ${card.checklist.length}` : '', card.notes ? 'notes' : '', card.sensitivity === 'private' ? 'private' : '', card.source === 'chat' ? 'added by Nefertiti' : ''].filter(Boolean).join(' · ');

export function Board({ api, onBack }: { api: Client; onBack: () => void }) {
  const [page, setPage] = useState<BoardsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [listId, setListId] = useState<string | null>(null);
  const [awayAsked, setAway] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [title, setTitle] = useState('');
  const [name, setName] = useState('');
  const edges = useEdges();

  useEffect(() => {
    api.boards().then(setPage, (err) => setError(text(err)));
  }, [api]);

  const run = (work: Promise<BoardsPage>, then?: (next: BoardsPage) => void) => {
    setWorking(true);
    setError(null);
    return work
      .then(
        (next) => {
          setPage(next);
          then?.(next);
        },
        (err) => setError(text(err)),
      )
      .finally(() => setWorking(false));
  };
  const refresh = () => {
    setRefreshing(true);
    api
      .boards()
      .then(setPage, (err) => setError(text(err)))
      .finally(() => setRefreshing(false));
  };

  const board: BoardData | undefined = page?.boards.find((b) => b.id === boardId) ?? page?.boards[0];
  const list = board?.lists.find((l) => l.id === listId) ?? board?.lists[0];
  // With nothing left put away, the board is shown again.
  const away = awayAsked && Boolean(board?.archived.length);
  const open = board ? [...board.lists.flatMap((l) => l.cards), ...board.archived].find((card) => card.id === openId) ?? null : null;

  // Return hands over what the field holds, since state can be a keystroke behind a fast typist.
  const newBoard = (typed?: string) => {
    const named = (typed ?? name).trim();
    if (!named) return;
    void run(api.addBoard({ name: named }), (next) => {
      setBoardId(next.boards[next.boards.length - 1]!.id);
      setListId(null);
      setName('');
      setMenu(false);
    });
  };
  const addCard = (typed?: string) => {
    const what = (typed ?? title).trim();
    if (!what || !list) return;
    void run(api.addBoardCard({ listId: list.id, title: what }), () => setTitle(''));
  };

  const body = () => {
    if (!page) return <Text style={s.hint}>{error ?? 'Loading…'}</Text>;
    if (!board)
      return (
        <>
          <Text style={s.head}>Your board</Text>
          <Text style={s.hint}>Lists of cards for work that moves through stages. It starts with To do, Doing and Done. She can add and move cards when you ask.</Text>
          <TextInput style={s.input} value={name} onChangeText={setName} placeholder="Name the board" placeholderTextColor={c.muted} maxLength={60} returnKeyType="done" onSubmitEditing={(e) => newBoard(e.nativeEvent.text)} accessibilityLabel="Name of the new board" />
          <Pressable style={[s.chip, s.gold, s.start]} disabled={working || !name.trim()} onPress={() => newBoard()} accessibilityRole="button">
            <Text style={[s.chipText, s.goldText]}>Start a board</Text>
          </Pressable>
          {error ? <Text style={s.error}>{error}</Text> : null}
        </>
      );
    if (away)
      return (
        <>
          <View style={s.between}>
            <Text style={s.head}>Put away</Text>
            <Pressable style={[s.chip, s.small]} onPress={() => setAway(false)} accessibilityRole="button">
              <Text style={s.chipText}>Back to the board</Text>
            </Pressable>
          </View>
          <Text style={s.hint}>Off the board and out of her way. Bring one back, or open it to delete it for good.</Text>
          {board.archived.map((card) => (
            <View key={card.id} style={[s.card, s.rowCard]}>
              <Pressable style={s.grow} onPress={() => setOpenId(card.id)} accessibilityRole="button" accessibilityLabel={card.title} accessibilityHint="Opens the card">
                <Text style={s.cardTitle}>{card.title}</Text>
              </Pressable>
              <Pressable style={[s.chip, s.small]} disabled={working} onPress={() => void run(api.setBoardCard(card.id, { archived: false }))} accessibilityRole="button" accessibilityLabel={`Bring back ${card.title}`}>
                <Text style={s.chipText}>Bring back</Text>
              </Pressable>
            </View>
          ))}
          {error ? <Text style={s.error}>{error}</Text> : null}
        </>
      );
    if (!list) return <Text style={s.hint}>This board has no lists. Add one on the web, under Board.</Text>;
    return (
      <>
        {list.cards.length === 0 ? <Text style={s.hint}>Nothing on {list.name}.</Text> : null}
        {list.cards.map((card) => {
          const due = dueText(card);
          const rest = facts(card);
          return (
            <Pressable key={card.id} style={s.card} onPress={() => setOpenId(card.id)} accessibilityRole="button" accessibilityLabel={[card.title, due ? `due ${due}` : '', rest].filter(Boolean).join(', ')} accessibilityHint="Opens the card">
              <Text style={[s.cardTitle, list.done && s.struck]}>{card.title}</Text>
              {due || rest ? (
                <Text style={s.meta}>
                  {due ? <Text style={!list.done && isLate(card) ? s.late : undefined}>{due}</Text> : null}
                  {due && rest ? ' · ' : ''}
                  {rest}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
        <View style={s.adding}>
          <TextInput style={[s.input, s.grow]} value={title} onChangeText={setTitle} placeholder={`Add a card to ${list.name}`} placeholderTextColor={c.muted} maxLength={200} returnKeyType="done" onSubmitEditing={(e) => addCard(e.nativeEvent.text)} submitBehavior="submit" accessibilityLabel={`New card on ${list.name}`} />
          <Pressable style={[s.chip, title.trim() ? s.gold : null]} disabled={working || !title.trim()} onPress={() => addCard()} accessibilityRole="button" accessibilityLabel="Add the card">
            <Text style={[s.chipText, title.trim() ? s.goldText : null]}>Add</Text>
          </Pressable>
        </View>
        {error ? <Text style={s.error}>{error}</Text> : null}
      </>
    );
  };

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.bar}>
        <Pressable onPress={onBack} style={s.chip} accessibilityRole="button" accessibilityLabel="Back to your day">
          <Text style={s.chipText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title} numberOfLines={1}>
          {board?.name ?? 'Board'}
        </Text>
        {board ? (
          <Pressable onPress={() => setMenu(true)} style={s.chip} accessibilityRole="button" accessibilityLabel="Boards and cards put away" accessibilityState={{ expanded: menu }}>
            <Text style={s.chipText}>⋯</Text>
          </Pressable>
        ) : null}
      </View>
      {board && !away && board.lists.length > 0 ? (
        <View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.lists} accessibilityRole="tablist">
            {board.lists.map((l) => {
              const on = l.id === list?.id;
              return (
                <Pressable key={l.id} style={[s.chip, s.small, on && s.gold]} onPress={() => setListId(l.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${l.name}, ${l.cards.length} card${l.cards.length === 1 ? '' : 's'}`}>
                  <Text style={[s.chipText, on && s.goldText]}>
                    {l.name} {l.cards.length}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.muted} />}>
        {body()}
      </ScrollView>

      <Modal visible={menu} transparent animationType="slide" onRequestClose={() => setMenu(false)} supportedOrientations={['portrait', 'landscape']}>
        <KeyboardAvoidingView style={s.veil} behavior="padding">
          <Pressable style={s.away} onPress={() => setMenu(false)} accessibilityRole="button" accessibilityLabel="Close" />
          <View style={[s.sheet, { paddingBottom: 12 + edges.bottom }]} accessibilityViewIsModal>
            <View style={s.between}>
              <Text style={s.head}>Boards</Text>
              <Pressable style={[s.chip, s.small]} onPress={() => setMenu(false)} accessibilityRole="button">
                <Text style={s.chipText}>Close</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {(page?.boards ?? []).map((b) => {
                const on = b.id === board?.id;
                return (
                  <Pressable
                    key={b.id}
                    style={[s.option, on && s.optionOn]}
                    onPress={() => {
                      setBoardId(b.id);
                      setListId(null);
                      setAway(false);
                      setMenu(false);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[s.cardTitle, on && s.optionNameOn]}>{on ? '✓ ' : ''}{b.name}</Text>
                    <Text style={s.meta}>{b.lists.reduce((n, l) => n + l.cards.length, 0)} cards on {b.lists.length} lists</Text>
                  </Pressable>
                );
              })}
              {board && board.archived.length > 0 ? (
                <Pressable
                  style={s.option}
                  onPress={() => {
                    setAway(true);
                    setMenu(false);
                  }}
                  accessibilityRole="button"
                >
                  <Text style={s.cardTitle}>Cards put away · {board.archived.length}</Text>
                </Pressable>
              ) : null}
              <Text style={s.label}>A new board</Text>
              <View style={s.adding}>
                <TextInput style={[s.input, s.grow]} value={name} onChangeText={setName} placeholder="Name the board" placeholderTextColor={c.muted} maxLength={60} returnKeyType="done" onSubmitEditing={(e) => newBoard(e.nativeEvent.text)} accessibilityLabel="Name of the new board" />
                <Pressable style={s.chip} disabled={working || !name.trim()} onPress={() => newBoard()} accessibilityRole="button" accessibilityLabel="Add the board">
                  <Text style={s.chipText}>Add</Text>
                </Pressable>
              </View>
              <Text style={s.hint}>Lists and boards are renamed, reordered and removed on the web, under Board.</Text>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {open && board ? <CardScreen key={open.id} card={open} board={board} working={working} error={error} run={(patch) => run(api.setBoardCard(open.id, patch))} onDelete={() => run(api.removeBoardCard(open.id)).then(() => setOpenId(null))} onClose={() => setOpenId(null)} /> : null}
    </KeyboardAvoidingView>
  );
}

/** One card, full screen: its words and date are saved with Save; steps, moving and putting away happen at once. */
function CardScreen({ card, board, working, error, run, onDelete, onClose }: { card: BoardCard; board: BoardData; working: boolean; error: string | null; run: (patch: BoardCardPatch) => Promise<void>; onDelete: () => void; onClose: () => void }) {
  const edges = useEdges();
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes);
  const [due, setDue] = useState<{ dueAt: string | null; allDay: boolean }>({ dueAt: card.dueAt, allDay: card.allDay });
  const [secret, setSecret] = useState(card.sensitivity === 'private');
  const [step, setStep] = useState('');
  const away = card.archivedAt !== null;
  const dirty = title.trim() !== card.title || notes !== card.notes || due.dueAt !== card.dueAt || secret !== (card.sensitivity === 'private');
  const steps = (next: CheckItem[]) => run({ checklist: next });
  const day = (days: number) => ({ dueAt: dayAhead(days).toISOString(), allDay: true });
  const sameDay = (days: number) => due.dueAt !== null && due.allDay && startOfDay(new Date(due.dueAt)) === dayAhead(days).getTime();
  const DAYS: [string, number][] = [['Today', 0], ['Tomorrow', 1], ['In a week', 7]];
  const other = due.dueAt !== null && !DAYS.some(([, n]) => sameDay(n));

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
        <View style={s.bar}>
          <Pressable onPress={onClose} style={s.chip} accessibilityRole="button" accessibilityLabel="Close the card">
            <Text style={s.chipText}>‹ Board</Text>
          </Pressable>
          <Text style={[s.meta, s.grow]} numberOfLines={1}>
            {away ? 'Put away' : board.lists.find((l) => l.id === card.listId)?.name}
            {card.source === 'chat' ? ' · added by Nefertiti' : ''}
          </Text>
          <Pressable style={[s.chip, dirty && s.gold]} disabled={working || !dirty || !title.trim()} onPress={() => void run({ title: title.trim(), notes, dueAt: due.dueAt, allDay: due.allDay, private: secret })} accessibilityRole="button" accessibilityLabel={dirty ? 'Save the card' : 'Saved'}>
            <Text style={[s.chipText, dirty && s.goldText]}>{dirty ? 'Save' : 'Saved'}</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <Text style={s.label}>Title</Text>
          <TextInput style={s.input} value={title} onChangeText={setTitle} maxLength={200} accessibilityLabel="Title" />
          <Text style={s.label}>Notes</Text>
          <TextInput style={[s.input, s.notes]} value={notes} onChangeText={setNotes} maxLength={4000} multiline textAlignVertical="top" accessibilityLabel="Notes" />
          <Text style={s.label}>Due</Text>
          <View style={s.chips}>
            <Pressable style={[s.chip, s.small, due.dueAt === null && s.gold]} onPress={() => setDue({ dueAt: null, allDay: false })} accessibilityRole="radio" accessibilityState={{ selected: due.dueAt === null }}>
              <Text style={[s.chipText, due.dueAt === null && s.goldText]}>No date</Text>
            </Pressable>
            {DAYS.map(([label, n]) => (
              <Pressable key={label} style={[s.chip, s.small, sameDay(n) && s.gold]} onPress={() => setDue(day(n))} accessibilityRole="radio" accessibilityState={{ selected: sameDay(n) }}>
                <Text style={[s.chipText, sameDay(n) && s.goldText]}>{label}</Text>
              </Pressable>
            ))}
            {other ? (
              <View style={[s.chip, s.small, s.gold]} accessibilityRole="radio" accessibilityState={{ selected: true }}>
                <Text style={[s.chipText, s.goldText]}>{dueText(due)}</Text>
              </View>
            ) : null}
          </View>
          <Text style={s.hint}>For another day or a time, tell her, or set it on the web.</Text>
          <Pressable style={s.check} onPress={() => setSecret(!secret)} accessibilityRole="checkbox" accessibilityState={{ checked: secret }}>
            <Text style={[s.box, secret && s.boxOn]}>{secret ? '✓' : ''}</Text>
            <Text style={[s.hint, s.grow]}>Private: she does not see it unless I allow private things for a message</Text>
          </Pressable>

          <Text style={s.head}>
            Steps{card.checklist.length ? ` · ${card.checklist.filter((x) => x.done).length} of ${card.checklist.length}` : ''}
          </Text>
          {card.checklist.map((item, i) => (
            <View key={`${i}-${item.text}`} style={s.step}>
              <Pressable style={[s.check, s.grow]} disabled={working} onPress={() => void steps(card.checklist.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} accessibilityRole="checkbox" accessibilityState={{ checked: item.done }} accessibilityLabel={item.text}>
                <Text style={[s.box, item.done && s.boxOn]}>{item.done ? '✓' : ''}</Text>
                <Text style={[s.cardTitle, s.grow, item.done && s.struck]}>{item.text}</Text>
              </Pressable>
              <Pressable style={s.remove} disabled={working} onPress={() => void steps(card.checklist.filter((_, j) => j !== i))} accessibilityRole="button" accessibilityLabel={`Remove the step ${item.text}`}>
                <Text style={s.meta}>✕</Text>
              </Pressable>
            </View>
          ))}
          <View style={s.adding}>
            <TextInput
              style={[s.input, s.grow]}
              value={step}
              onChangeText={setStep}
              placeholder="Add a step"
              placeholderTextColor={c.muted}
              maxLength={200}
              returnKeyType="done"
              submitBehavior="submit"
              onSubmitEditing={(e) => {
                const typed = e.nativeEvent.text.trim();
                if (typed) void steps([...card.checklist, { text: typed, done: false }]).then(() => setStep(''));
              }}
              accessibilityLabel="New step"
            />
            <Pressable style={s.chip} disabled={working || !step.trim()} onPress={() => void steps([...card.checklist, { text: step.trim(), done: false }]).then(() => setStep(''))} accessibilityRole="button" accessibilityLabel="Add the step">
              <Text style={s.chipText}>Add</Text>
            </Pressable>
          </View>

          <Text style={s.head}>{away ? 'Put away' : 'Move to'}</Text>
          <View style={s.chips}>
            {away ? (
              <Pressable style={s.chip} disabled={working} onPress={() => void run({ archived: false })} accessibilityRole="button">
                <Text style={s.chipText}>Bring back</Text>
              </Pressable>
            ) : (
              <>
                {board.lists.map((l) => {
                  const on = l.id === card.listId;
                  return (
                    <Pressable key={l.id} style={[s.chip, s.small, on && s.gold]} disabled={working || on} onPress={() => void run({ listId: l.id })} accessibilityRole="radio" accessibilityState={{ selected: on }}>
                      <Text style={[s.chipText, on && s.goldText]}>{l.name}</Text>
                    </Pressable>
                  );
                })}
              </>
            )}
          </View>
          <View style={[s.chips, s.end]}>
            {away ? null : (
              <Pressable style={s.chip} disabled={working} onPress={() => void run({ archived: true }).then(onClose)} accessibilityRole="button">
                <Text style={s.chipText}>Put away</Text>
              </Pressable>
            )}
            <Pressable style={[s.chip, s.danger]} disabled={working} onPress={() => Alert.alert(`Delete “${card.title}”?`, 'This cannot be undone.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: onDelete }])} accessibilityRole="button">
              <Text style={[s.chipText, s.dangerText]}>Delete</Text>
            </Pressable>
          </View>
          {error ? <Text style={s.error}>{error}</Text> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { color: c.text, fontSize: 20, fontFamily: serif, flex: 1 },
  lists: { paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  body: { padding: 16, gap: 10, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  head: { color: c.text, fontSize: 17, fontFamily: serif, marginTop: 6 },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  label: { color: c.muted, fontSize: 12 },
  meta: { color: c.muted, fontSize: 12.5, lineHeight: 18 },
  late: { color: c.clay },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  grow: { flex: 1, minWidth: 0 },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14, gap: 3 },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { color: c.text, fontSize: 15, lineHeight: 21 },
  struck: { textDecorationLine: 'line-through', color: c.muted },
  adding: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, color: c.text, fontSize: 15 },
  notes: { minHeight: 96 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  end: { marginTop: 10 },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  small: { paddingVertical: 6, paddingHorizontal: 12 },
  start: { alignSelf: 'flex-start' },
  chipText: { color: c.text, fontSize: 13 },
  gold: { backgroundColor: c.gold, borderColor: c.gold },
  goldText: { color: '#1b1206', fontWeight: '600' },
  danger: { borderColor: c.clay },
  dangerText: { color: c.clay },
  check: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 4 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: c.muted, color: '#1b1206', textAlign: 'center', lineHeight: 19, fontSize: 14, fontWeight: '700', overflow: 'hidden' },
  boxOn: { backgroundColor: c.gold, borderColor: c.gold },
  step: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  remove: { padding: 8 },
  veil: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  away: { flex: 1 },
  sheet: { maxHeight: '75%', width: '100%', maxWidth: COLUMN, alignSelf: 'center', backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 14, paddingHorizontal: 16 },
  sheetBody: { paddingVertical: 10, gap: 10 },
  option: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, gap: 2 },
  optionOn: { borderColor: c.gold },
  optionNameOn: { color: c.gold, fontWeight: '600' },
});
