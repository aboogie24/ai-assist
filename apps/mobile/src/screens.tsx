import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, FlatList, Keyboard, KeyboardAvoidingView, Linking, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { classLabel, STEP_UP_TEXT, routineKind, routineWhen, type Errand, type Routine, type RoutineCadence } from '@ai-assist/core';
import { Formatted } from './formatted';
import { useEdges } from './layout';
import type { NudgeControls } from './nudges';
import type { MessageRow, Row, Talk } from './talk';
import type { VoiceControls } from './voice';

// The same colours as the web app, so the two read as one product.
export const c = { bg: '#0e0b14', panel: '#17121e', panel2: '#1f1929', line: '#2c2438', text: '#f1e9dd', muted: '#a79bb3', gold: '#dba94a', lapis: '#8fa5ff', clay: '#e07a5f', ok: '#7fd6a4' };
export const serif = Platform.select({ ios: 'Palatino', default: 'serif' });

const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d.*$/, '');
const timeOf = (at: string) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayKey = (at: string) => new Date(at).toDateString();
function dayTitle(at: string): string {
  const d = new Date(at);
  if (d.toDateString() === new Date().toDateString()) return 'Today';
  if (d.toDateString() === new Date(Date.now() - 86_400_000).toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}
const VERB = { add: 'Remembered', update: 'Updated', forget: 'Forgot' } as const;

export function Orb({ size, thinking, listening = false }: { size: number; thinking: boolean; listening?: boolean }) {
  const scale = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: 1.06, duration: thinking ? 550 : 2000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: thinking ? 550 : 2000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [scale, thinking]);
  return (
    <Animated.View style={[s.orb, listening && s.orbListening, { width: size, height: size, borderRadius: size / 2, shadowRadius: Math.min(28, size * 0.3), transform: [{ scale }] }]}>
      <View style={[s.orbCore, { width: size * 0.42, height: size * 0.42, borderRadius: size * 0.21, top: size * 0.14, left: size * 0.16 }]} />
    </Animated.View>
  );
}

/** `talkButton`, when given, stands where Send does until something is typed: the thumb's place is for talking first. */
export type Draft = { text: string; setText: (text: string) => void; /** Send this one off as an errand, where that is offered. */ background: boolean; setBackground: (on: boolean) => void; /** Use the web for this one, where web access is on. */ web: boolean; setWeb: (on: boolean) => void };

/**
 * What is being typed, kept above the screens: the same words are still in the box after the phone is opened or
 * closed, which moves the composer from one layout to another.
 */
export function useDraft(): Draft {
  const [text, setText] = useState('');
  const [background, setBackground] = useState(false);
  const [web, setWeb] = useState(false);
  return useMemo(() => ({ text, setText, background, setBackground, web, setWeb }), [text, background, web]);
}

export function Composer({ draft: held, placeholder, busy, webOk = false, onSend, onSendOff, talkButton }: { draft: Draft; placeholder: string; busy: boolean; /** Web access is on: offer the Web chip. */ webOk?: boolean; onSend: (text: string, web: boolean) => boolean; onSendOff?: (text: string, web?: boolean) => Promise<boolean>; talkButton?: ReactNode }) {
  const { text: draft, setText: setDraft, background, setBackground, setWeb } = held;
  const web = webOk && held.web;
  const chips = Boolean(onSendOff) || webOk;
  const edges = useEdges();
  const send = () => {
    if (background && onSendOff) {
      void onSendOff(draft, web).then((sent) => {
        if (!sent) return;
        setDraft('');
        setBackground(false);
        setWeb(false);
      });
    } else if (onSend(draft, web)) {
      setDraft('');
      setWeb(false);
    }
  };
  return (
    <>
    {chips ? (
      <View style={s.sendOff}>
        {onSendOff ? (
          <Pressable style={[s.ghost, background && s.ghostOn]} onPress={() => setBackground(!background)} accessibilityRole="switch" accessibilityState={{ checked: background }} accessibilityLabel="In the background">
            <Text style={[s.ghostText, background && s.ghostOnText]}>In the background</Text>
          </Pressable>
        ) : null}
        {webOk ? (
          <Pressable style={[s.ghost, web && s.ghostOn]} onPress={() => setWeb(!web)} accessibilityRole="switch" accessibilityState={{ checked: web }} accessibilityLabel="Web" accessibilityHint="Searches the web for the next message you send.">
            <Text style={[s.ghostText, web && s.ghostOnText]}>Web</Text>
          </Pressable>
        ) : null}
        {background || web ? <Text style={[s.actionLabel, { flex: 1 }]}>{background ? (web ? 'I work on it with the web and notify you when it is done.' : 'I work on it and notify you when it is done.') : 'I search the web for this one. Private notes stay out.'}</Text> : null}
      </View>
    ) : null}
    <View style={[s.composer, { paddingBottom: edges.bottom }, chips ? { borderTopWidth: 0, paddingTop: 6 } : null]}>
      <TextInput
        style={s.input}
        value={draft}
        onChangeText={setDraft}
        placeholder={placeholder}
        placeholderTextColor={c.muted}
        multiline
        accessibilityLabel="Message"
      />
      {talkButton && !draft.trim() ? (
        talkButton
      ) : (
        <Pressable style={[s.send, (busy || !draft.trim()) && s.dim]} onPress={send} disabled={busy || !draft.trim()} accessibilityRole="button" accessibilityLabel="Send">
          <Text style={s.sendText}>{busy ? '…' : 'Send'}</Text>
        </Pressable>
      )}
    </View>
    </>
  );
}

const elapsed = (errand: Errand) => {
  if (!errand.startedAt) return '';
  const minutes = Math.floor(((errand.finishedAt ? new Date(errand.finishedAt).getTime() : Date.now()) - new Date(errand.startedAt).getTime()) / 60_000);
  return minutes < 1 ? 'under a minute' : `${minutes} min`;
};

export type When = Pick<Routine, 'cadence' | 'weekday' | 'at'>;
const CADENCES: { value: RoutineCadence; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
];
const DAY_LETTERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const isClock = (text: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text);

/** How often and at what time. The time is typed as 24-hour HH:MM; `onChange` is given it only once it reads as one. */
export function WhenPicker({ value, onChange, disabled = false }: { value: When; onChange: (next: When) => void; disabled?: boolean }) {
  const [typed, setTyped] = useState(value.at);
  return (
    <View style={{ gap: 6 }}>
      <View style={[s.actionRow, { flexWrap: 'wrap' }]}>
        {CADENCES.map((k) => (
          <Pressable key={k.value} style={[s.ghost, value.cadence === k.value && s.ghostOn, disabled && s.dim]} disabled={disabled} onPress={() => onChange({ ...value, cadence: k.value, weekday: k.value === 'weekly' ? (value.weekday ?? 1) : null })} accessibilityRole="radio" accessibilityState={{ checked: value.cadence === k.value }}>
            <Text style={[s.ghostText, value.cadence === k.value && s.ghostOnText]}>{k.label}</Text>
          </Pressable>
        ))}
      </View>
      {value.cadence === 'weekly' ? (
        <View style={[s.actionRow, { flexWrap: 'wrap', gap: 6 }]}>
          {DAY_LETTERS.map((d, i) => (
            <Pressable key={d} style={[s.ghost, { paddingHorizontal: 9 }, value.weekday === i && s.ghostOn, disabled && s.dim]} disabled={disabled} onPress={() => onChange({ ...value, weekday: i })} accessibilityRole="radio" accessibilityState={{ checked: value.weekday === i }}>
              <Text style={[s.ghostText, value.weekday === i && s.ghostOnText]}>{d}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={s.actionRow}>
        <Text style={s.actionLabel}>At</Text>
        <TextInput
          style={[s.clock, !isClock(typed) && { borderColor: c.clay }]}
          value={typed}
          editable={!disabled}
          onChangeText={(t) => {
            setTyped(t);
            if (isClock(t)) onChange({ ...value, at: t });
          }}
          placeholder="08:00"
          placeholderTextColor={c.muted}
          keyboardType="numbers-and-punctuation"
          maxLength={5}
          accessibilityLabel="Time, as 24-hour hours and minutes"
        />
        <Text style={s.actionLabel}>{isClock(typed) ? '24-hour time' : 'Write it like 08:00 or 17:30'}</Text>
      </View>
    </View>
  );
}

/** The card on a reply that offered a routine: nothing is kept until Save. */
function RoutineCard({ routine, busy, onSave, onJustOnce }: { routine: Routine; busy: boolean; onSave: (when: When) => Promise<void>; onJustOnce: () => void }) {
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [when, setWhen] = useState<When>({ cadence: routine.cadence, weekday: routine.weekday, at: routine.at });
  if (routine.status === 'saved')
    return (
      <View style={[s.action, { borderColor: c.line }]} accessibilityLabel="A routine">
        <Text style={s.actionTitle}>{routine.text}</Text>
        <Text style={s.actionLabel}>
          Routine · {routineWhen(routine)} · {routineKind(routine.web)}
        </Text>
      </View>
    );
  return (
    <View style={s.action} accessibilityLabel="A routine she offered">
      <Text style={s.actionTitle}>{routine.text}</Text>
      <Text style={s.actionLabel}>
        {routineWhen(when)} · {routineKind(routine.web)}. Each run is an errand: I change nothing, private memories stay out, and I notify you when it is done.
      </Text>
      {editing ? <WhenPicker value={when} onChange={setWhen} disabled={working} /> : null}
      <View style={[s.actionRow, { flexWrap: 'wrap' }]}>
        <Pressable
          style={[s.chipGold, (working || busy) && s.dim]}
          disabled={working || busy}
          onPress={() => {
            setWorking(true);
            void onSave(when).finally(() => setWorking(false));
          }}
          accessibilityRole="button"
        >
          <Text style={s.chipGoldText}>{working ? 'Saving…' : 'Save routine'}</Text>
        </Pressable>
        {!editing ? (
          <Pressable style={[s.ghost, (working || busy) && s.dim]} disabled={working || busy} onPress={() => setEditing(true)} accessibilityRole="button">
            <Text style={s.ghostText}>Change time</Text>
          </Pressable>
        ) : null}
        <Pressable style={[s.ghost, (working || busy) && s.dim]} disabled={working || busy} onPress={onJustOnce} accessibilityRole="button">
          <Text style={s.ghostText}>Just once now</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** On a finished errand: make it a routine. */
function RepeatErrand({ errand, onRepeat }: { errand: Errand; onRepeat: (when: When) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [when, setWhen] = useState<When>({ cadence: 'weekdays', weekday: null, at: '08:00' });
  if (errand.routineId) return <Text style={s.actionLabel}>This is part of a routine.</Text>;
  if (!open)
    return (
      <View style={s.actionRow}>
        <Pressable style={s.ghost} onPress={() => setOpen(true)} accessibilityRole="button">
          <Text style={s.ghostText}>Repeat this</Text>
        </Pressable>
      </View>
    );
  return (
    <>
      <WhenPicker value={when} onChange={setWhen} disabled={working} />
      <View style={s.actionRow}>
        <Pressable
          style={[s.chipGold, working && s.dim]}
          disabled={working}
          onPress={() => {
            setWorking(true);
            void onRepeat(when).finally(() => setWorking(false));
          }}
          accessibilityRole="button"
        >
          <Text style={s.chipGoldText}>{working ? 'Saving…' : 'Save'}</Text>
        </Pressable>
        <Pressable style={[s.ghost, working && s.dim]} disabled={working} onPress={() => setOpen(false)} accessibilityRole="button">
          <Text style={s.ghostText}>Cancel</Text>
        </Pressable>
      </View>
    </>
  );
}

/** The card on a reply that offered or started an errand: accept it, watch what she does, stop it. */
function ErrandCard({ errand, busy, onStart, onStop, onAnswerNow, onRepeat }: { errand: Errand; busy: boolean; onStart: () => Promise<void>; onStop: () => Promise<void>; onAnswerNow: () => void; onRepeat: (when: When) => Promise<void> }) {
  const [working, setWorking] = useState(false);
  const act = (work: () => Promise<void>) => {
    setWorking(true);
    void work().finally(() => setWorking(false));
  };
  const live = errand.status === 'queued' || errand.status === 'running';
  const head =
    errand.status === 'offered' ? 'Work on this in the background' : errand.status === 'queued' ? 'Waiting to start' : errand.status === 'running' ? `Working on it · ${elapsed(errand)}` : errand.status === 'done' ? `Finished in ${elapsed(errand)}` : errand.status === 'stopped' ? 'Stopped' : 'Not finished';
  const steps = errand.steps.slice(-4);
  return (
    <View style={[s.action, !live && errand.status !== 'offered' && { borderColor: c.line }]} accessibilityLabel="An errand">
      <View style={[s.actionRow, { justifyContent: 'space-between', marginTop: 0 }]}>
        <Text style={[s.actionTitle, { flex: 1 }]}>{head}</Text>
        {live ? (
          <Pressable style={[s.ghost, working && s.dim]} disabled={working} onPress={() => act(onStop)} accessibilityRole="button" accessibilityLabel="Stop this errand">
            <Text style={s.ghostText}>Stop</Text>
          </Pressable>
        ) : null}
      </View>
      {errand.status === 'offered' ? (
        <>
          <Text style={s.actionLabel}>
            I take up to {errand.maxMinutes} {errand.maxMinutes === 1 ? 'minute' : 'minutes'} and notify you when it is done. I change nothing while I work, and private memories stay out.
          </Text>
          <View style={s.actionRow}>
            <Pressable style={[s.chipGold, (working || busy) && s.dim]} disabled={working || busy} onPress={() => act(onStart)} accessibilityRole="button">
              <Text style={s.chipGoldText}>{working ? 'Starting…' : 'Start'}</Text>
            </Pressable>
            <Pressable style={[s.ghost, (working || busy) && s.dim]} disabled={working || busy} onPress={onAnswerNow} accessibilityRole="button">
              <Text style={s.ghostText}>Answer now instead</Text>
            </Pressable>
          </View>
        </>
      ) : null}
      {live && errand.web !== null ? <Text style={s.actionLabel}>{errand.web ? 'Reading the web, so nothing private is in front of me.' : 'Working with your own things, off the web.'}</Text> : null}
      {live ? steps.map((step, i) => <Text key={step.at + step.text} style={[s.actionLabel, i === steps.length - 1 && { color: c.text }]}>{step.text}</Text>) : null}
      {errand.status === 'queued' ? <Text style={s.actionLabel}>This starts in a moment, or after the errand that is running now. They go one at a time.</Text> : null}
      {errand.status === 'done' ? <Text style={s.actionLabel}>The result is the next reply from me below.</Text> : null}
      {errand.status === 'done' ? <RepeatErrand errand={errand} onRepeat={onRepeat} /> : null}
      {errand.status === 'failed' ? <Text style={s.actionLabel}>{errand.problem ?? 'Something went wrong while I was working on this.'}</Text> : null}
      {errand.status === 'stopped' ? <Text style={s.actionLabel}>You stopped this. Ask again whenever you want it.</Text> : null}
    </View>
  );
}

/** Shown above the composer while the conversation is about one thing on the Atlas. */
function ScopeChip({ talk }: { talk: Talk }) {
  if (!talk.scope) return null;
  return (
    <Pressable style={s.scope} onPress={() => talk.setScope(null)} accessibilityRole="button" accessibilityLabel={`Stop talking about ${talk.scope.name}`}>
      <Text style={s.scopeText}>About {talk.scope.name}  ✕</Text>
    </Pressable>
  );
}

const ACTION_TITLE = { create_event: 'Add to your calendar', update_event: 'Change a calendar event', create_card: 'Add a Trello card', update_card: 'Change a Trello card', update_email: 'File an email', draft_email: 'Save an email draft', send_email: 'Send an email', use_tool: 'Run an outside tool', save_skill: 'Save a skill', unknown: 'Something I proposed' } as const;
const ACTION_CONFIRM = { create_event: 'Add event', update_event: 'Change event', create_card: 'Add card', update_card: 'Change card', update_email: 'Do it', draft_email: 'Save draft', send_email: 'Send it', use_tool: 'Run it', save_skill: 'Save skill', unknown: 'Confirm' } as const;
const ACTION_STATE = { proposed: 'Not done yet', running: 'Working…', done: 'Done', cancelled: 'Cancelled', failed: 'Did not go through' } as const;

/** Something she proposed, with exactly what it will do. Nothing has happened until Confirm is pressed. */
function ActionCard({ action, onDecide, onAskAgain, locked = false }: { action: MessageRow['actions'][number]; onDecide: (confirm: boolean, always?: boolean) => void; onAskAgain?: (allowanceId: string) => void; locked?: boolean }) {
  const [working, setWorking] = useState(false);
  const p = action.payload;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const lines: [string, string][] =
    action.kind === 'use_tool'
      ? [['Tool', action.target], ['With', JSON.stringify(p.input ?? {}, null, 1)], ['It answered', action.status === 'done' ? (action.result ?? '') : '']]
      : action.kind === 'save_skill'
      ? [['Skill', action.target], ['When to use it', str(p.description)], ['Instructions', str(p.body)], ['Result', action.status === 'done' ? (action.result ?? '') : '']]
      : action.kind === 'create_event'
      ? [['What', str(p.title)], ['When', [str(p.start), str(p.end)].filter(Boolean).join(' to ').replace(/T/g, ' ')], ['Where', str(p.location)], ['Notes', str(p.notes)]]
      : action.kind === 'update_event'
        ? [['Event', action.target], ['New title', str(p.title)], ['New time', [str(p.start), str(p.end)].filter(Boolean).join(' to ').replace(/T/g, ' ')], ['New place', str(p.location)], ['New notes', typeof p.notes === 'string' ? p.notes || '(cleared)' : ''], ['Mind', typeof p.notes === 'string' ? 'These notes replace the event’s description.' : '']]
      : action.kind === 'update_card'
        ? [['Card', action.target], ['New title', str(p.title)], ['New notes', typeof p.notes === 'string' ? p.notes || '(cleared)' : ''], ['New due date', typeof p.due === 'string' ? p.due.replace('T', ' ') || '(removed)' : ''], ['Move to list', str(p.list)], ['Mark', typeof p.done === 'boolean' ? (p.done ? 'Complete' : 'Not complete') : ''], ['Archive', p.archive === true ? 'Yes' : ''], ['Add comment', str(p.comment)]]
      : action.kind === 'update_email'
        ? [['Message', action.target], ['Do', [p.read === true ? 'Mark as read' : p.read === false ? 'Mark as unread' : '', p.star === true ? 'Star' : p.star === false ? 'Remove the star' : '', p.archive === true ? 'Archive' : '', p.trash === true ? 'Move to Trash' : ''].filter(Boolean).join('; ')]]
      : action.kind === 'create_card'
        ? [['Card', str(p.title)], ['Due', str(p.due).replace('T', ' ')], ['Notes', str(p.notes)]]
        : [['To', Array.isArray(p.to) ? p.to.join(', ') : ''], ['Subject', str(p.subject)], ['Message', str(p.body)]];
  // A kind this build has never heard of: the server is newer than the app.
  if (action.kind === 'unknown') {
    return (
      <View style={[s.action, { borderColor: c.line }]} accessibilityLabel={ACTION_TITLE.unknown}>
        <Text style={s.actionTitle}>{ACTION_TITLE.unknown}</Text>
        <Text style={s.actionLine}>This app is older than the server, so it cannot show what I proposed{action.target ? ` (${action.target})` : ''}. Open it on the web, or update the app. Nothing has been done.</Text>
      </View>
    );
  }
  const sending = action.kind === 'send_email';
  return (
    <View style={[s.action, sending && action.status === 'proposed' && { borderColor: c.clay }, action.status !== 'proposed' && { borderColor: c.line }]} accessibilityLabel={ACTION_TITLE[action.kind]}>
      <Text style={s.actionTitle}>
        {ACTION_TITLE[action.kind]} <Text style={s.meta}> {action.status === 'done' && action.auto ? 'Done without asking' : ACTION_STATE[action.status]}</Text>
      </Text>
      {[...lines, ['Goes to', action.target] as [string, string]]
        .filter(([, v]) => v)
        .map(([label, value]) => (
          <Text key={label} style={s.actionLine}>
            <Text style={s.actionLabel}>{label}  </Text>
            {value}
          </Text>
        ))}
      {action.status === 'proposed' ? (
        <>
          {sending ? <Text style={s.gateText}>This sends from your address as soon as you confirm, and cannot be taken back.</Text> : null}
          <View style={s.actionRow}>
            <Pressable
              style={[s.chipGold, sending && { backgroundColor: c.clay }, (working || locked) && s.dim]}
              disabled={working || locked}
              accessibilityRole="button"
              onPress={() => {
                setWorking(true);
                onDecide(true);
              }}
            >
              <Text style={[s.chipGoldText, sending && { color: '#fff' }]}>{working ? 'Working…' : ACTION_CONFIRM[action.kind]}</Text>
            </Pressable>
            <Pressable style={[s.ghost, (working || locked) && s.dim]} disabled={working || locked} accessibilityRole="button" onPress={() => onDecide(false)}>
              <Text style={s.ghostText}>Cancel</Text>
            </Pressable>
          </View>
          {action.standing ? (
            <>
              <Pressable
                style={[s.ghost, { alignSelf: 'flex-start' }, (working || locked) && s.dim]}
                disabled={working || locked}
                accessibilityRole="button"
                onPress={() => {
                  setWorking(true);
                  onDecide(true, true);
                }}
              >
                <Text style={s.ghostText}>{ACTION_CONFIRM[action.kind]}, and stop asking</Text>
              </Pressable>
              <Text style={s.actionLabel}>“Stop asking” covers only this: {action.standing}. You can take it back under Routines.</Text>
            </>
          ) : null}
        </>
      ) : null}
      {action.status === 'done' && action.allowanceId ? (
        <>
          <Text style={s.actionLabel}>
            {action.auto ? 'You said I need not ask for this' : 'I will not ask for this again'}
            {action.standing ? `: ${action.standing}.` : '.'}
          </Text>
          {onAskAgain ? (
            <Pressable style={[s.ghost, { alignSelf: 'flex-start' }]} accessibilityRole="button" onPress={() => onAskAgain(action.allowanceId!)}>
              <Text style={s.ghostText}>Ask me next time</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
      {action.status === 'done' && action.auto && !action.allowanceId ? <Text style={s.actionLabel}>I will ask next time.</Text> : null}
      {action.status === 'done' && action.resultUrl ? (
        <Text style={[s.actionLine, { color: c.lapis }]} accessibilityRole="link" onPress={() => void Linking.openURL(action.resultUrl!)}>
          Open it
        </Text>
      ) : null}
      {action.error && action.status !== 'done' ? <Text style={s.actionLabel}>{action.error}</Text> : null}
    </View>
  );
}

function ReplyExtras({ row, busy, canRetry, errands, onAskAgain, onAllowPrivate, onAllowTopic, onSearchWeb, onDecide }: { row: MessageRow; busy: boolean; canRetry: boolean; /** Offered when she said this one needed the web. Left out where web access is off. */ onSearchWeb?: (row: MessageRow) => void; errands?: Pick<Talk, 'errandAct' | 'answerNow' | 'saveRoutine' | 'repeatErrand'>; onAskAgain?: (actionId: string, allowanceId: string) => void; onAllowPrivate: (row: MessageRow) => void; onAllowTopic: (row: MessageRow, topic: { id: string; name: string }) => void; onDecide: (actionId: string, confirm: boolean, always?: boolean) => Promise<void> }) {
  // With two or more waiting, one press decides them all, one after another. Sending mail keeps its own button.
  const [run, setRun] = useState<{ at: number; of: number } | null>(null);
  const waiting = row.actions.filter((a) => a.status === 'proposed' && a.kind !== 'send_email' && a.kind !== 'unknown');
  const all = async (confirm: boolean) => {
    const todo = waiting;
    try {
      for (let i = 0; i < todo.length; i++) {
        setRun({ at: i + 1, of: todo.length });
        await onDecide(todo[i]!.id, confirm);
      }
    } finally {
      setRun(null);
    }
  };
  return (
    <>
      {waiting.length > 1 || run ? (
        <View style={[s.action, { borderColor: c.gold }]} accessibilityLabel="All proposed actions">
          <Text style={s.actionLine}>{run ? `Working on ${run.at} of ${run.of}…` : `${waiting.length} things are waiting for you. Each is listed below, exactly as it will be done.`}</Text>
          <View style={s.actionRow}>
            <Pressable style={[s.chipGold, run && s.dim]} disabled={Boolean(run)} accessibilityRole="button" onPress={() => void all(true)}>
              <Text style={s.chipGoldText}>{run ? 'Working…' : `Confirm all ${waiting.length}`}</Text>
            </Pressable>
            <Pressable style={[s.ghost, run && s.dim]} disabled={Boolean(run)} accessibilityRole="button" onPress={() => void all(false)}>
              <Text style={s.ghostText}>Cancel all</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {row.actions.map((a) => (
        <ActionCard key={a.id + a.status} action={a} locked={Boolean(run)} onDecide={(confirm, always) => void onDecide(a.id, confirm, always)} onAskAgain={onAskAgain ? (allowanceId) => onAskAgain(a.id, allowanceId) : undefined} />
      ))}
      {row.errand && errands ? <ErrandCard errand={row.errand} busy={busy} onStart={() => errands.errandAct(row.errand!.id, 'start')} onStop={() => errands.errandAct(row.errand!.id, 'stop')} onAnswerNow={() => void errands.answerNow(row)} onRepeat={(when) => errands.repeatErrand(row.errand!, when)} /> : null}
      {row.routine && errands ? <RoutineCard routine={row.routine} busy={busy} onSave={(when) => errands.saveRoutine(row.routine!.id, when)} onJustOnce={() => void errands.answerNow(row)} /> : null}
      {row.error ? <Text style={s.error}>{row.error}</Text> : null}
      {row.webWanted && onSearchWeb && canRetry && row.id && !row.pending ? (
        <Pressable style={[s.chipGold, busy && s.dim]} disabled={busy} onPress={() => onSearchWeb(row)} accessibilityRole="button" accessibilityHint="Asks the same question again, this time searching the web.">
          <Text style={s.chipGoldText}>Search the web</Text>
        </Pressable>
      ) : null}
      {row.pending && row.stepping ? <Text style={s.meta}>{STEP_UP_TEXT}…</Text> : null}
      {row.model && !row.pending ? (
        <Text style={s.meta}>
          {shortModel(row.model)}
          {classLabel(row.taskClass, row.steppedFrom)}
          {row.notice ? ` · ${row.notice}` : ''}
        </Text>
      ) : null}
      {row.withheldPrivate > 0 && !row.pending ? (
        <View style={s.gate}>
          <Text style={s.gateText}>
            I held back {row.withheldPrivate} private {row.withheldPrivate === 1 ? 'memory or note' : 'memories or notes'}.
          </Text>
          {canRetry && row.id ? (
            <Pressable style={[s.chipGold, busy && s.dim]} disabled={busy} onPress={() => onAllowPrivate(row)}>
              <Text style={s.chipGoldText}>Use {row.withheldPrivate === 1 ? 'it' : 'them'} this once</Text>
            </Pressable>
          ) : null}
          {canRetry && row.id
            ? row.withheldTopics.map((t) => (
                <Pressable key={t.id} style={[s.chipPlain, busy && s.dim]} disabled={busy} onPress={() => onAllowTopic(row, t)} accessibilityRole="button" accessibilityHint={`From now on, private memories and notes that name ${t.name} are used without asking.`}>
                  <Text style={s.gateText}>Always for {t.name}</Text>
                </Pressable>
              ))
            : null}
        </View>
      ) : null}
      {row.changes.map((ch) => (
        <View key={ch.fact.id + ch.action} style={s.memchip}>
          <Text style={s.memText}>
            <Text style={s.memVerb}>{VERB[ch.action]}: </Text>
            {ch.fact.text}
            {ch.fact.sensitivity === 'private' ? '  · private' : ''}
          </Text>
        </View>
      ))}
    </>
  );
}

/** Presence: where the phone opens. One question, one answer; swipe up for the day. */
export function Presence({ talk, draft, beside = false, voice, nudges, userName, tasksLine, onOpenStream, onOpenAtlas, onOpenTasks }: { talk: Talk; draft: Draft; /** Another screen is open in a pane beside this one, so this composer is the only one. */ beside?: boolean; voice: VoiceControls; nudges: NudgeControls; userName: string; /** Her task list in one line. Null until it has been read. */ tasksLine: { title: string; detail: string; late: boolean } | null; onOpenStream: () => void; onOpenAtlas: () => void; onOpenTasks: () => void }) {
  const edges = useEdges();
  // The large orb gives way to the keyboard: with it up there is only room for the words.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', () => setTyping(true));
    const down = Keyboard.addListener('keyboardDidHide', () => setTyping(false));
    return () => {
      up.remove();
      down.remove();
    };
  }, []);
  /** What she proposed and nobody has answered yet. Confirmed or cancelled in the day, where the whole proposal shows. */
  const waiting = useMemo(() => talk.rows.flatMap((r) => (r.kind === 'message' ? r.actions.filter((a) => a.status === 'proposed') : [])), [talk.rows]);
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const [asked, setAsked] = useState<string | null>(null);
  const [replyKey, setReplyKey] = useState<string | null>(null);
  const reply = talk.rows.find((r): r is MessageRow => r.kind === 'message' && r.key === replyKey) ?? null;
  /** Set when the question was spoken, so the answer is spoken too. */
  const speakNext = useRef(false);
  const spokenId = useRef<string | null>(null);

  /** How many stretches of which reply have been handed to the player. */
  const fed = useRef({ key: '', n: 0 });
  const { enqueue } = voice;

  // A spoken question gets a spoken answer, a sentence or two at a time while it is still being written.
  useEffect(() => {
    if (!reply?.speech || !speakNext.current) return;
    if (fed.current.key !== reply.key) fed.current = { key: reply.key, n: 0 };
    for (; fed.current.n < reply.speech.length; fed.current.n++) enqueue(reply.speech[fed.current.n]!);
  }, [reply, enqueue]);

  // If the server sent no speech along the way (an older server), read the whole reply once it is complete.
  useEffect(() => {
    if (!reply || reply.pending || reply.error || !reply.id || !reply.content) return;
    if (!speakNext.current || spokenId.current === reply.id) return;
    speakNext.current = false;
    spokenId.current = reply.id;
    if (voice.hasVoice && !reply.speech?.length) void voice.play(reply.id);
  }, [reply, voice]);

  const heard = (text: string) => {
    const key = talk.say(text, { speak: true });
    if (!key) return;
    setAsked(text);
    setReplyKey(key);
    speakNext.current = true;
  };
  const speaking = voice.speaking || Boolean(reply?.id && voice.playing === reply.id);
  const canHear = voice.available && voice.hasVoice && reply?.content && !reply.error && (speaking || (reply.id && !reply.pending));

  // One finger up opens the day; two fingers spreading apart open the Atlas.
  const pinchStart = useRef(0);
  const cancelVoice = voice.cancel;
  const swipe = useMemo(() => {
    const spread = (touches: readonly { pageX: number; pageY: number }[]) => Math.hypot(touches[0]!.pageX - touches[1]!.pageX, touches[0]!.pageY - touches[1]!.pageY);
    return PanResponder.create({
      onMoveShouldSetPanResponder: (e, g) => e.nativeEvent.touches.length === 2 || (g.dy < -24 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5),
      onPanResponderGrant: () => {
        pinchStart.current = 0;
      },
      onPanResponderMove: (e) => {
        const touches = e.nativeEvent.touches;
        if (touches.length !== 2 || pinchStart.current < 0) return;
        if (pinchStart.current === 0) {
          pinchStart.current = spread(touches);
          // A finger may have landed on the orb; that was not a request to listen.
          void cancelVoice();
        } else if (spread(touches) > pinchStart.current * 1.3 + 30) {
          pinchStart.current = -1;
          onOpenAtlas();
        }
      },
      onPanResponderRelease: (_e, g) => {
        if (pinchStart.current === 0 && g.dy < -60) onOpenStream();
      },
    });
  }, [onOpenStream, onOpenAtlas, cancelVoice]);

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.presenceTop} {...swipe.panHandlers}>
        <View style={s.brand}>
          <View style={s.brandDot} />
          <Text style={s.brandName}>Nefertiti</Text>
        </View>
        {reply ? <Text style={s.asked}>{voice.recording ? 'I’m listening…' : voice.transcribing ? 'Hearing you…' : asked}</Text> : null}
      </View>
      {reply ? (
        <ScrollView style={s.replyScroll} contentContainerStyle={s.replyBody}>
          {reply.content ? <Formatted text={reply.content} style={s.reply} /> : <Text style={s.reply}>{reply.pending ? '…' : ''}</Text>}
          {canHear ? (
            <Pressable style={s.hear} onPress={() => (speaking ? voice.stopPlaying() : void voice.play(reply.id!))} accessibilityRole="button">
              <Text style={s.hearText}>{speaking ? 'Stop' : 'Hear it'}</Text>
            </Pressable>
          ) : null}
          <ReplyExtras
            row={reply}
            busy={talk.busy}
            canRetry
            errands={{
              errandAct: talk.errandAct,
              saveRoutine: talk.saveRoutine,
              repeatErrand: talk.repeatErrand,
              answerNow: (row) => {
                const key = talk.answerNow(row);
                if (key) setReplyKey(key);
                return key;
              },
            }}
            onDecide={(id, confirm, always) => talk.decide(reply.key, id, confirm, always)}
            onAskAgain={(id, allowanceId) => void talk.askAgain(reply.key, id, allowanceId)}
            onAllowPrivate={(row) => {
              const key = talk.allowPrivate(row);
              if (key) setReplyKey(key);
            }}
            onAllowTopic={(row, topic) => {
              void talk.allowTopic(row, topic).then((key) => {
                if (key) setReplyKey(key);
              });
            }}
            onSearchWeb={
              talk.webOk
                ? (row) => {
                    const key = talk.searchWeb(row);
                    if (key) setReplyKey(key);
                  }
                : undefined
            }
          />
        </ScrollView>
      ) : (
        <View style={[s.grow, s.greeting]} {...swipe.panHandlers}>
          {voice.available && !typing ? (
            <Pressable style={s.bigOrb} disabled={voice.transcribing || (talk.busy && !voice.recording)} onPressIn={() => void voice.start()} onPressOut={() => void voice.stop(heard)} accessibilityRole="button" accessibilityLabel="Hold to talk">
              <Orb size={voice.recording ? 124 : 112} thinking={talk.busy || voice.transcribing} listening={voice.recording} />
            </Pressable>
          ) : null}
          <Text style={s.h1}>{voice.recording ? 'I’m listening…' : voice.transcribing ? 'Hearing you…' : `${hello}, ${userName}.`}</Text>
          {voice.available && !voice.recording && !voice.transcribing ? <Text style={s.meta}>Hold the orb to talk, or type</Text> : null}
        </View>
      )}
      {talk.error ? <Text style={[s.error, s.center]}>{talk.error}</Text> : null}
      {voice.error ? <Text style={[s.error, s.center]}>{voice.error}</Text> : null}
      {waiting.length > 0 || nudges.list.length > 0 || tasksLine ? (
        <View style={s.homeCard}>
          {waiting.length > 0 ? (
            <Pressable style={s.homeRow} onPress={onOpenStream} accessibilityRole="button" accessibilityLabel={`Needs you: ${waiting.length === 1 ? ACTION_TITLE[waiting[0]!.kind] : `${waiting.length} things`}`} accessibilityHint="Opens your day, where you confirm or cancel">
              <View style={s.nudgeBody}>
                <Text style={s.needs}>NEEDS YOU · {waiting.length}</Text>
                <Text style={s.nudgeTitle} numberOfLines={1}>
                  {waiting.length === 1 ? ACTION_TITLE[waiting[0]!.kind] : `${ACTION_TITLE[waiting[0]!.kind]}, and ${waiting.length - 1} more`}
                </Text>
                <Text style={s.nudgeText} numberOfLines={1}>
                  Nothing happens until you confirm
                </Text>
              </View>
              <Text style={s.tasksGo}>›</Text>
            </Pressable>
          ) : null}
          {nudges.list.slice(0, 2).map((n, i) => (
            <View key={n.id} style={[s.homeRow, (i > 0 || waiting.length > 0) && s.homeRowNext]}>
              <View style={[s.homeDot, n.kind === 'due' && { backgroundColor: c.clay }, n.kind === 'event' && { backgroundColor: c.lapis }]} />
              <Pressable style={s.nudgeBody} disabled={!n.messageId && !n.url} onPress={() => (n.messageId ? onOpenStream() : n.url ? void Linking.openURL(n.url) : undefined)} accessibilityRole="button" accessibilityLabel={`${n.title}. ${n.text}`} accessibilityHint={n.messageId ? 'Opens your day to read it' : n.url ? 'Opens it in its own app' : undefined}>
                <Text style={s.nudgeTitle} numberOfLines={1}>
                  {n.title}
                </Text>
                <Text style={s.nudgeText} numberOfLines={2}>
                  {n.text}
                </Text>
              </Pressable>
              <Pressable style={s.nudgeClose} onPress={() => nudges.dismiss(n.id)} accessibilityRole="button" accessibilityLabel={`Dismiss: ${n.title}`} hitSlop={8}>
                <Text style={s.ghostText}>✕</Text>
              </Pressable>
            </View>
          ))}
          {nudges.list.length > 2 ? (
            <Pressable style={[s.homeRow, s.homeRowNext, s.homeClear]} onPress={() => nudges.dismiss('all')} accessibilityRole="button">
              <Text style={s.dayLinkText}>Clear all {nudges.list.length}</Text>
            </Pressable>
          ) : null}
          {tasksLine ? (
            <Pressable style={[s.homeRow, (waiting.length > 0 || nudges.list.length > 0) && s.homeRowNext]} onPress={onOpenTasks} accessibilityRole="button" accessibilityLabel={`${tasksLine.title}. ${tasksLine.detail}`} accessibilityHint="Opens your tasks">
              <View style={s.nudgeBody}>
                <Text style={s.tasksTitle} numberOfLines={1}>
                  {tasksLine.title}
                </Text>
                <Text style={[s.nudgeText, tasksLine.late && { color: c.clay }]} numberOfLines={1}>
                  {tasksLine.detail}
                </Text>
              </View>
              <Text style={s.tasksGo}>›</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <ScopeChip talk={talk} />
      <Composer
        draft={draft}
        placeholder={talk.scope ? `Ask about ${talk.scope.name}…` : asked ? 'Ask something else…' : 'Ask, or tell me something to keep…'}
        busy={talk.busy}
        onSendOff={beside ? talk.sendOff : undefined}
        webOk={talk.webOk}
        talkButton={
          voice.available ? (
            <Pressable
              style={s.talk}
              disabled={voice.transcribing || (talk.busy && !voice.recording)}
              onPressIn={() => void voice.start()}
              onPressOut={() => void voice.stop(heard)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Hold to talk"
            >
              <Orb size={voice.recording ? 60 : 48} thinking={talk.busy || voice.transcribing} listening={voice.recording} />
            </Pressable>
          ) : undefined
        }
        onSend={(text, web) => {
          const key = talk.say(text, { web });
          if (!key) return false;
          setAsked(text.trim());
          setReplyKey(key);
          return true;
        }}
      />
    </KeyboardAvoidingView>
  );
}

/** Stream: the day as a timeline, with the composer talking into now. */
export function Stream({ talk, draft, beside = false }: { talk: Talk; draft: Draft; /** Presence is open in a pane beside this one: the composer is there. */ beside?: boolean }) {
  const list = useRef<FlatList<Row>>(null);
  const edges = useEdges();
  // The list follows what is newest only while the reader is at the end of it. Someone reading further back stays
  // where they were, also when the window changes width (the phone opened or closed) and every row changes height.
  // `y` of `height` at `width` is where the reader's own finger left the list. While the window is changing size the
  // list passes through layouts nobody chose (for a moment it is as wide as the whole window), and where it sits in
  // those is not the reader's doing, so it is not recorded: `moved` is set until they scroll again.
  const scroll = useRef({ atEnd: true, y: 0, width: 0, height: 0, nowWidth: 0, nowHeight: 0, moved: false, touched: false });
  const leftAt = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    scroll.current.atEnd = contentSize.height - layoutMeasurement.height - contentOffset.y < 48;
  };
  const moveTo = (offset: number) => {
    // The list reports the end of this move like the end of a fling; it is not one.
    scroll.current.touched = false;
    list.current?.scrollToOffset({ offset, animated: false });
  };
  const lastMessageKey = [...talk.rows].reverse().find((r) => r.kind === 'message')?.key;

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]} behavior="padding">
      <View style={s.bar}>
        <Text style={s.barTitle} numberOfLines={1}>
          Your day
        </Text>
        <Pressable style={[s.barChip, talk.busy && s.dim]} disabled={talk.busy} onPress={() => void talk.say('Give me my brief.', { brief: true })} accessibilityRole="button" accessibilityHint="What is due soon and what changed lately in your connected sources">
          <Text style={s.barChipText}>Brief me</Text>
        </Pressable>
        <Pressable style={[s.barChip, talk.fresh && s.ghostOn, talk.busy && s.dim]} disabled={talk.busy || talk.fresh} onPress={talk.newThread} accessibilityRole="button" accessibilityState={{ selected: talk.fresh }} accessibilityHint="The next thing you say starts a conversation of its own">
          <Text style={[s.barChipText, talk.fresh && s.ghostOnText]}>New thread</Text>
        </Pressable>
      </View>
      {talk.fresh ? <Text style={s.fresh}>The next thing you say starts a new thread.</Text> : null}
      <FlatList
        ref={list}
        data={talk.rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={s.listBody}
        scrollEventThrottle={32}
        onScroll={(e) => {
          if (!scroll.current.moved) scroll.current.y = e.nativeEvent.contentOffset.y;
        }}
        onScrollBeginDrag={() => {
          const at = scroll.current;
          Object.assign(at, { touched: true, moved: false, width: at.nowWidth, height: at.nowHeight });
        }}
        // Only the reader's own finger decides whether they have left the end: the list's own moves as it fills do not.
        onScrollEndDrag={leftAt}
        onMomentumScrollEnd={(e) => {
          if (scroll.current.touched) leftAt(e);
          scroll.current.touched = false;
        }}
        onContentSizeChange={(width, height) => {
          const at = scroll.current;
          Object.assign(at, { nowWidth: width, nowHeight: height });
          if (!at.width) Object.assign(at, { width, height });
          if (at.width !== width) at.moved = true;
          // To the height just reported: the list's own idea of its end can lag behind rows it has yet to measure.
          if (at.atEnd) moveTo(height);
          // Reflowed at another width: the same part of the day stays in view, by how far down the reader had got.
          else if (at.moved && at.height) moveTo((at.y * height) / at.height);
          // Rows were added at the same width, below what is being read.
          else at.height = height;
        }}
        ListHeaderComponent={
          talk.hasMore ? (
            <Pressable style={s.earlier} onPress={() => void talk.loadEarlier()}>
              <Text style={s.ghostText}>Show earlier</Text>
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={talk.loaded ? <Text style={[s.asked, s.empty]}>Nothing here yet. Tell me about your day.</Text> : undefined}
        renderItem={({ item: row, index }) => {
          const newDay = index === 0 || dayKey(talk.rows[index - 1]!.at) !== dayKey(row.at);
          const tone = row.kind === 'memory' ? c.gold : row.kind === 'file' ? c.lapis : row.role === 'assistant' ? c.clay : c.muted;
          return (
            <View>
              {newDay ? <Text style={s.day}>{dayTitle(row.at)}</Text> : null}
              <View style={s.moment}>
                <Text style={s.time}>{timeOf(row.at)}</Text>
                <View style={s.rail}>
                  <View style={[s.dot, { backgroundColor: tone }]} />
                </View>
                <View style={s.body}>
                  {row.kind === 'message' ? (
                    <>
                      <Text style={[s.who, { color: tone }]}>{row.role === 'user' ? 'YOU' : 'NEFERTITI'}</Text>
                      {row.role === 'user' ? (
                        <View style={s.bubble}>
                          <Text style={s.mine}>{row.content}</Text>
                        </View>
                      ) : (
                        row.content ? <Formatted text={row.content} style={s.replySmall} /> : <Text style={s.replySmall}>{row.pending ? '…' : ''}</Text>
                      )}
                      {row.files.length > 0 ? <Text style={s.meta}>With {row.files.map((f) => f.name).join(', ')}</Text> : null}
                      {row.role === 'assistant' ? <ReplyExtras row={row} busy={talk.busy} canRetry={row.key === lastMessageKey} errands={talk} onDecide={(id, confirm, always) => talk.decide(row.key, id, confirm, always)} onAskAgain={(id, allowanceId) => void talk.askAgain(row.key, id, allowanceId)} onAllowPrivate={(r) => void talk.allowPrivate(r)} onAllowTopic={(r, t) => void talk.allowTopic(r, t)} onSearchWeb={talk.webOk ? (r) => void talk.searchWeb(r) : undefined} /> : null}
                    </>
                  ) : row.kind === 'memory' ? (
                    <View style={s.memchip}>
                      <Text style={s.memText}>
                        <Text style={s.memVerb}>{row.change}: </Text>
                        {row.text}
                        {row.sensitivity === 'private' ? '  · private' : ''}
                      </Text>
                    </View>
                  ) : (
                    <View style={[s.memchip, { borderLeftColor: c.lapis }]}>
                      <Text style={s.memText}>
                        <Text style={[s.memVerb, { color: c.lapis }]}>File: </Text>
                        {row.file.name}
                      </Text>
                    </View>
                  )}
                </View>
              </View>
            </View>
          );
        }}
      />
      {beside ? (
        <View style={{ height: edges.bottom }} />
      ) : (
        <>
          {talk.error ? <Text style={[s.error, s.center]}>{talk.error}</Text> : null}
          <ScopeChip talk={talk} />
          <Composer draft={draft} placeholder={talk.scope ? `Ask about ${talk.scope.name}…` : 'Talk into now…'} busy={talk.busy} webOk={talk.webOk} onSend={(text, web) => Boolean(talk.say(text, { web }))} onSendOff={talk.sendOff} />
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  grow: { flex: 1 },
  dim: { opacity: 0.5 },
  center: { textAlign: 'center', paddingHorizontal: 16 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', paddingHorizontal: 16 },
  brandDot: { width: 18, height: 18, borderRadius: 9, backgroundColor: c.gold },
  brandName: { color: c.text, fontFamily: serif, fontSize: 18 },
  // Room around the orb for its glow.
  bigOrb: { width: 148, height: 148, alignItems: 'center', justifyContent: 'center' },
  homeCard: { marginHorizontal: 14, marginBottom: 8, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  homeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 9, paddingHorizontal: 14 },
  homeRowNext: { borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth },
  homeClear: { justifyContent: 'center', minHeight: 44 },
  homeDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.gold },
  needs: { color: c.gold, fontSize: 11, fontWeight: '600', letterSpacing: 0.9 },
  h1: { color: c.text, fontSize: 26, fontFamily: serif, textAlign: 'center' },
  asked: { color: c.muted, fontSize: 15, textAlign: 'center', paddingHorizontal: 24 },
  empty: { marginTop: 80 },
  orb: { backgroundColor: c.gold, shadowColor: c.gold, shadowOpacity: 0.55, shadowRadius: 28, shadowOffset: { width: 0, height: 0 }, elevation: 12, overflow: 'hidden' },
  orbCore: { position: 'absolute', backgroundColor: '#ffe2a6', opacity: 0.55 },
  orbListening: { backgroundColor: c.clay, shadowColor: c.clay, shadowOpacity: 0.9 },
  hear: { alignSelf: 'flex-start', borderWidth: 1, borderColor: c.line, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 14, marginTop: 10 },
  hearText: { color: c.text, fontSize: 13 },
  presenceTop: { alignItems: 'center', gap: 12, paddingTop: 14, paddingBottom: 12 },
  greeting: { alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 24 },
  // Room for the orb's glow, and the same height as the Send button it stands in for.
  talk: { width: 60, height: 48, alignItems: 'center', justifyContent: 'center' },
  replyScroll: { flex: 1 },
  replyBody: { paddingHorizontal: 22, paddingBottom: 12, gap: 8 },
  reply: { color: c.text, fontFamily: serif, fontSize: 21, lineHeight: 30 },
  replySmall: { color: c.text, fontFamily: serif, fontSize: 17, lineHeight: 25 },
  meta: { color: c.muted, fontSize: 10.5, letterSpacing: 0.8, textTransform: 'uppercase' },
  error: { color: c.clay, fontSize: 13 },
  gate: { borderColor: c.clay, borderWidth: 1, borderRadius: 10, padding: 9, gap: 8, backgroundColor: c.panel },
  gateText: { color: c.text, fontSize: 13 },
  chipPlain: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12, alignSelf: 'flex-start' },
  chipGold: { backgroundColor: c.gold, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12, alignSelf: 'flex-start' },
  chipGoldText: { color: '#1b1206', fontWeight: '600', fontSize: 12 },
  action: { alignSelf: 'stretch', borderColor: c.gold, borderWidth: 1, borderRadius: 12, backgroundColor: c.panel, padding: 10, gap: 5 },
  actionTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
  actionLine: { color: c.text, fontSize: 13.5, lineHeight: 19 },
  actionLabel: { color: c.muted, fontSize: 12 },
  actionRow: { flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 2 },
  memchip: { borderColor: c.line, borderWidth: 1, borderLeftWidth: 2, borderLeftColor: c.gold, borderRadius: 10, padding: 8, backgroundColor: c.panel, alignSelf: 'stretch' },
  memText: { color: c.text, fontSize: 13 },
  memVerb: { color: c.gold },
  nudgeBody: { flex: 1, gap: 2 },
  nudgeTitle: { color: c.text, fontSize: 15, fontWeight: '600' },
  nudgeText: { color: c.muted, fontSize: 13 },
  nudgeClose: { width: 44, height: 44, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  tasksTitle: { color: c.text, fontSize: 15 },
  tasksGo: { color: c.muted, fontSize: 22 },
  scope: { alignSelf: 'flex-start', marginLeft: 14, marginBottom: 6, backgroundColor: c.panel2, borderColor: c.gold, borderWidth: 1, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 12 },
  scopeText: { color: c.gold, fontSize: 12.5 },
  dayLink: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 16 },
  dayLinkText: { color: c.muted, fontSize: 13 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 14, paddingTop: 10, borderTopColor: c.line, borderTopWidth: 1 },
  input: { flex: 1, backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 11, color: c.text, fontSize: 16, maxHeight: 120 },
  send: { backgroundColor: c.gold, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16 },
  sendText: { color: '#1b1206', fontWeight: '600' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: 1 },
  barTitle: { color: c.text, fontSize: 20, fontWeight: '600', flex: 1 },
  ghost: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12 },
  barChip: { borderColor: c.line, borderWidth: 1, borderRadius: 10, minHeight: 40, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  barChipText: { color: c.text, fontSize: 13 },
  fresh: { color: c.muted, fontSize: 13, paddingHorizontal: 14, paddingTop: 8 },
  ghostText: { color: c.muted, fontSize: 13 },
  ghostOn: { backgroundColor: c.text, borderColor: c.text },
  clock: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 10, paddingVertical: 6, paddingHorizontal: 10, color: c.text, fontSize: 15, minWidth: 68, textAlign: 'center' },
  ghostOnText: { color: '#111', fontWeight: '600' },
  sendOff: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 8, borderTopColor: c.line, borderTopWidth: 1 },
  earlier: { alignSelf: 'center', borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 14, marginBottom: 6 },
  listBody: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 16 },
  day: { color: c.text, fontSize: 18, fontWeight: '600', marginTop: 14, marginBottom: 8 },
  moment: { flexDirection: 'row', gap: 6 },
  time: { width: 54, textAlign: 'right', color: c.muted, fontSize: 11, paddingTop: 3 },
  rail: { width: 12, alignItems: 'center', borderLeftColor: c.line },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
  body: { flex: 1, paddingBottom: 14, gap: 5, alignItems: 'flex-start' },
  who: { fontSize: 10, letterSpacing: 1.2 },
  bubble: { backgroundColor: c.panel2, borderRadius: 14, borderBottomRightRadius: 4, paddingVertical: 8, paddingHorizontal: 12 },
  mine: { color: c.text, fontSize: 15 },
});
