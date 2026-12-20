'use client';

import { classLabel, ERRAND_STARTED_TEXT, ROUTINE_SAVED_TEXT, STEP_UP_TEXT, type Routine, type Action, type ChatInput, type Errand, type FileInfo, type FileRef, type MemoryChange, type StreamItem, type TaskClass, type User, type WebUse } from '@ai-assist/core';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { ActionCards } from './actions';
import { ErrandCard } from './errands';
import { RoutineCard } from './routines';
import { Formatted } from './formatted';
import { Nudges } from './proactive';
import { api, errorText } from './api';
import { Presence } from './presence';
import { shortUrl, Sources } from './webaccess';
import { useVoice } from './voice';
import { Icon } from './icons';

/** A message on the timeline, either loaded from the server or being written right now. */
export interface MessageRow {
  kind: 'message';
  key: string;
  at: string;
  /** Server id, once known. */
  id: string | null;
  conversationId: string | null;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  taskClass: TaskClass | null;
  /** The class this reply started on, when it was handed to a stronger model part-way. */
  steppedFrom: TaskClass | null;
  withheldPrivate: number;
  /** Who and what the held-back ones name; each can be allowed for good. */
  withheldTopics: { id: string; name: string }[];
  notice: string | null;
  files: FileRef[];
  changes: MemoryChange[];
  /** What this reply proposed to do. */
  actions: Action[];
  /** What this reply took from the web, once it is finished. */
  web: WebUse | null;
  /** The errand this reply offered or started. */
  errand: Errand | null;
  /** The routine this reply offered. */
  routine: Routine | null;
  /** While it is being written: what she is searching for or reading right now. */
  webStep: string | null;
  /** Ids of changes the owner has undone from the chip. */
  undone: string[];
  /** Stretches of this reply to play aloud, in order, when the question was spoken. Not kept once the page reloads. */
  speech?: string[];
  pending: boolean;
  error: string | null;
}
type MemoryRow = Extract<StreamItem, { kind: 'memory' }> & { key: string };
type FileRow = Extract<StreamItem, { kind: 'file' }> & { key: string };
type Row = MessageRow | MemoryRow | FileRow;

/** The moment the owner is talking into, shown above the composer. */
interface About {
  when: string;
  excerpt: string;
}

/** This device's time zone, so "tomorrow at 3" means the owner's 3. */
const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

const blank = (role: MessageRow['role'], content = '', files: FileRef[] = []): MessageRow => ({
  kind: 'message',
  key: crypto.randomUUID(),
  at: new Date().toISOString(),
  id: null,
  conversationId: null,
  role,
  content,
  model: null,
  taskClass: null,
  steppedFrom: null,
  withheldPrivate: 0,
  withheldTopics: [],
  notice: null,
  files,
  changes: [],
  actions: [],
  web: null,
  errand: null,
  routine: null,
  webStep: null,
  undone: [],
  pending: role === 'assistant',
  error: null,
});

const fromServer = (item: StreamItem): Row =>
  item.kind === 'message'
    ? {
        ...blank(item.message.role, item.message.content, item.message.files),
        key: item.id,
        at: item.at,
        id: item.id,
        conversationId: item.conversationId,
        model: item.message.model,
        taskClass: item.message.taskClass,
        steppedFrom: item.message.steppedFrom ?? null,
        withheldPrivate: item.message.withheldPrivate,
        withheldTopics: item.message.withheldTopics ?? [],
        actions: item.message.actions ?? [],
        web: item.message.web ?? null,
        errand: item.message.errand ?? null,
        routine: item.message.routine ?? null,
        pending: false,
      }
    : { ...item, key: `${item.kind}-${item.id}` };

/** A conversation is picked up again if its last message is newer than this; otherwise a new one starts. */
const CONTINUE_WITHIN_MS = 6 * 3_600_000;

export const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d.*$/, '');
const CLASSES: { value: NonNullable<ChatInput['taskClass']>; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'quick', label: 'Quick' },
  { value: 'general', label: 'General' },
  { value: 'deep', label: 'Think hard' },
];
const VERB = { add: 'Remembered', update: 'Updated', forget: 'Forgot' } as const;

const dayKey = (at: string) => new Date(at).toDateString();
const timeOf = (at: string) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function dayLabel(at: string): { title: string; sub: string } {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  const date = d.toLocaleDateString([], { month: 'long', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  if (d.toDateString() === today.toDateString()) return { title: 'Today', sub: `${d.toLocaleDateString([], { weekday: 'long' })}, ${date}` };
  if (d.toDateString() === yesterday.toDateString()) return { title: 'Yesterday', sub: `${d.toLocaleDateString([], { weekday: 'long' })}, ${date}` };
  return { title: d.toLocaleDateString([], { weekday: 'long' }), sub: date };
}
const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
const excerptOf = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 220 ? `${flat.slice(0, 220)}…` : flat;
};

const SPEAK_KEY = 'nefertiti.speakReplies';
/** The height the owner dragged the message field to. Remembered in this browser only. */
const FIELD_KEY = 'nefertiti.messageFieldHeight';
/** The message field grows with its text up to this share of the window; dragging can take it further. */
const FIELD_GROWS_TO = 0.5;
const FIELD_DRAGS_TO = 0.7;
const FIELD_STEP = 24;

export function Stream({
  user,
  active,
  memoryVersion,
  onMemoryChanged,
  presenceOpen,
  onPresenceClose,
  scope,
  onClearScope,
  reviewAsk,
  ask,
  compose,
  show,
  chat,
  refresh = 0,
  onChatStarted,
  onActivity,
  onBusy,
}: {
  user: User;
  active: boolean;
  /** Bumped when memory changes anywhere, so the timeline can pick up changes made under Me. */
  memoryVersion: number;
  onMemoryChanged: () => void;
  presenceOpen: boolean;
  onPresenceClose: () => void;
  /** Someone or something from the Atlas that the next messages are about. */
  scope: { id: string; name: string } | null;
  onClearScope: () => void;
  /** Goes up by one each time a weekly review is asked for from elsewhere. */
  reviewAsk: number;
  /** Something to say on the owner's behalf, asked for on the Atlas; `n` changes each time. */
  ask: { n: number; text: string } | null;
  /** Words to put in the message box, from the Schedule. Nothing is sent until the owner sends it. */
  compose?: { text: string; n: number } | null;
  /** A reply to bring into view, from a clicked notification. */
  show: { messageId: string | null; n: number } | null;
  /**
   * What this pane shows. Missing: the whole day, every conversation in time order. With an id: that one
   * conversation and nothing else. With a null id: a new conversation that starts with the first message.
   */
  chat?: { id: string | null; title: string };
  /** Goes up when something was said in another pane, so this one reloads the next time it is looked at. */
  refresh?: number;
  /** A new conversation got its id from the server. */
  onChatStarted?: (id: string) => void;
  /** A reply finished, so the list of conversations has changed. */
  onActivity?: () => void;
  /** A reply started or stopped being written. */
  onBusy?: (busy: boolean) => void;
}) {
  const chatId = chat ? chat.id : undefined;
  /** The conversation this pane was opened on. A new chat that has since been given an id is still the same pane. */
  const openedOn = useRef(chatId);
  const [rows, setRows] = useState<Row[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [draft, setDraft] = useState('');
  const [taskClass, setTaskClass] = useState<NonNullable<ChatInput['taskClass']>>('auto');
  /** Whether web access is on under Me, and the owner's choice for the next message. */
  const [webOn, setWebOn] = useState(false);
  const [webChoice, setWebChoice] = useState<'auto' | 'on' | 'off'>('auto');
  const [background, setBackground] = useState(false);
  // "Speak replies": she reads each reply aloud while she writes it. Remembered in this browser only.
  const voice = useVoice(active);
  const [speakOn, setSpeakOn] = useState(false);
  /** The reply being read aloud, and how many of its stretches have been handed to the player. */
  const aloud = useRef<{ key: string; n: number } | null>(null);
  useEffect(() => {
    try {
      setSpeakOn(window.localStorage.getItem(SPEAK_KEY) === '1');
    } catch {}
  }, []);
  const chooseSpeak = (on: boolean) => {
    setSpeakOn(on);
    if (!on) {
      aloud.current = null;
      voice.stopPlaying();
    }
    try {
      window.localStorage.setItem(SPEAK_KEY, on ? '1' : '0');
    } catch {}
  };
  const { enqueue } = voice;
  useEffect(() => {
    const at = aloud.current;
    const row = at ? rows.find((r): r is MessageRow => r.kind === 'message' && r.key === at.key) : null;
    if (!at || !row?.speech) return;
    for (; at.n < row.speech.length; at.n++) enqueue(row.speech[at.n]!);
  }, [rows, enqueue]);
  useEffect(() => {
    if (!active) return;
    api.webAccess().then((s) => setWebOn(s.enabled && s.available), () => setWebOn(false));
  }, [active]);
  const web = webOn && webChoice !== 'auto' ? webChoice === 'on' : undefined;
  const [attached, setAttached] = useState<FileInfo[]>([]);
  const [about, setAbout] = useState<About | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  // Reading a file for memories: which one is being read, and what came of each.
  const [learning, setLearning] = useState<string | null>(null);
  const [learned, setLearned] = useState<Record<string, string>>({});
  const [topError, setTopError] = useState<string | null>(null);
  /** The reply the Presence bar is showing, if it started one. */
  const [presenceKey, setPresenceKey] = useState<string | null>(null);

  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  // The message field: as tall as its text, never shorter than the height the owner dragged it to.
  const [fieldHeight, setFieldHeight] = useState<number | null>(null);
  const [winHeight, setWinHeight] = useState(0);
  const fieldFloor = useRef(0);
  const dragFrom = useRef<{ y: number; height: number } | null>(null);
  useEffect(() => {
    try {
      const kept = Number(window.localStorage.getItem(FIELD_KEY));
      if (kept > 0) setFieldHeight(kept);
    } catch {}
    const measure = () => setWinHeight(window.innerHeight);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || !winHeight) return;
    // If the latest moment is in view, keep it in view as the field takes room from the thread.
    const thread = threadRef.current;
    const atEnd = !!thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight < 40;
    el.style.height = 'auto';
    const edges = el.offsetHeight - el.clientHeight;
    const text = el.scrollHeight + edges;
    if (!draft) fieldFloor.current = text;
    const dragged = Math.min(fieldHeight ?? 0, Math.round(winHeight * FIELD_DRAGS_TO));
    const height = Math.max(Math.min(text, Math.round(winHeight * FIELD_GROWS_TO)), dragged);
    el.style.height = `${height}px`;
    el.style.overflowY = text > height ? 'auto' : 'hidden';
    if (atEnd && thread) thread.scrollTop = thread.scrollHeight;
  }, [draft, fieldHeight, winHeight, active]);
  const keepFieldHeight = (to: number | null) => {
    const floor = fieldFloor.current || 60;
    const height = to === null || to <= floor ? null : Math.min(Math.round(to), Math.round(window.innerHeight * FIELD_DRAGS_TO));
    setFieldHeight(height);
    try {
      if (height === null) window.localStorage.removeItem(FIELD_KEY);
      else window.localStorage.setItem(FIELD_KEY, String(height));
    } catch {}
  };
  const convRef = useRef<string | null>(null);
  const freshRef = useRef(false);
  /** Undefined on the whole-day view; otherwise the conversation this pane is for (null until it starts). */
  const chatRef = useRef(openedOn.current);
  const started = useRef(onChatStarted);
  started.current = onChatStarted;
  const activity = useRef(onActivity);
  activity.current = onActivity;
  /** Follow the newest moment unless the owner has scrolled up to read. */
  const stickRef = useRef(true);
  // A reply being brought into view, and until when the Stream should leave the scroll position alone afterwards.
  const wanted = useRef<string | null>(null);
  const heldUntil = useRef(0);
  /** Scroll height before older moments were added on top, to keep the view still. */
  const anchorRef = useRef<number | null>(null);
  const seenMemoryRef = useRef(memoryVersion);
  const ownChangeRef = useRef(0);

  const load = useCallback(async () => {
    try {
      // One conversation: only its messages, and everything typed here continues it, however old it is.
      if (chatRef.current !== undefined) {
        const id = convRef.current ?? chatRef.current;
        if (id) {
          const list = await api.messages(id);
          setRows(list.map((message) => fromServer({ kind: 'message', id: message.id, at: message.createdAt, conversationId: id, message })));
          convRef.current = id;
        } else {
          freshRef.current = true;
        }
        setHasMore(false);
        if (!wanted.current && Date.now() > heldUntil.current) stickRef.current = true;
        setTopError(null);
        return;
      }
      const page = await api.stream();
      const next = page.items.map(fromServer);
      setRows(next);
      setHasMore(page.hasMore);
      const last = [...next].reverse().find((r): r is MessageRow => r.kind === 'message');
      if (!freshRef.current) convRef.current = last && Date.now() - new Date(last.at).getTime() < CONTINUE_WITHIN_MS ? last.conversationId : null;
      // A reload normally lands on now, but not while a particular reply is being shown.
      if (!wanted.current && Date.now() > heldUntil.current) stickRef.current = true;
      setTopError(null);
    } catch (err) {
      setTopError(errorText(err));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Something was said in one conversation while this pane was hidden: catch up when it is shown again.
  const refreshed = useRef(refresh);
  useEffect(() => {
    if (!active || busy || refresh === refreshed.current) return;
    refreshed.current = refresh;
    void load();
  }, [active, busy, refresh, load]);

  // Memory changed under Me while the Stream was in the background: show it when the owner comes back.
  useEffect(() => {
    if (!active || busy || memoryVersion === seenMemoryRef.current) return;
    const mine = ownChangeRef.current;
    ownChangeRef.current = 0;
    const changedElsewhere = memoryVersion - seenMemoryRef.current > mine;
    seenMemoryRef.current = memoryVersion;
    if (changedElsewhere) void load();
  }, [active, busy, memoryVersion, load]);

  useLayoutEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (anchorRef.current !== null) {
      el.scrollTop += el.scrollHeight - anchorRef.current;
      anchorRef.current = null;
    } else if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [rows, active]);

  const memoryChanged = useCallback(() => {
    ownChangeRef.current += 1;
    onMemoryChanged();
  }, [onMemoryChanged]);

  const patch = useCallback((key: string, change: (row: MessageRow) => MessageRow) => {
    setRows((all) => all.map((r) => (r.key === key && r.kind === 'message' ? change(r) : r)));
  }, []);

  const run = useCallback(
    async (input: ChatInput, replyKey: string, userKey: string | null) => {
      setBusy(true);
      setTopError(null);
      stickRef.current = true;
      try {
        await api.chat(input, (event) => {
          if (event.type === 'meta') {
            // The first message of a new chat is where it gets its id.
            if (chatRef.current === null && convRef.current === null) started.current?.(event.conversationId);
            convRef.current = event.conversationId;
            freshRef.current = false;
            if (userKey && event.userMessageId) patch(userKey, (r) => ({ ...r, id: event.userMessageId, conversationId: event.conversationId }));
            patch(replyKey, (r) => ({ ...r, conversationId: event.conversationId, model: event.model, taskClass: event.taskClass, withheldPrivate: event.withheldPrivate, withheldTopics: event.withheldTopics ?? [], notice: event.notice }));
          } else if (event.type === 'stepup') {
            patch(replyKey, (r) => ({ ...r, steppedFrom: r.taskClass, taskClass: event.taskClass, model: event.model, webStep: STEP_UP_TEXT }));
          } else if (event.type === 'web') {
            patch(replyKey, (r) => ({ ...r, webStep: event.kind === 'search' ? `Searching the web for “${event.text.slice(0, 80)}”` : `Reading ${shortUrl(event.text)}` }));
          } else if (event.type === 'tool') {
            patch(replyKey, (r) => ({ ...r, webStep: event.server === 'skill' ? `Using your ${event.tool} skill` : event.asks ? `Preparing ${event.server} · ${event.tool} for you to confirm` : `Asking ${event.server} · ${event.tool}` }));
          } else if (event.type === 'delta') {
            patch(replyKey, (r) => ({ ...r, content: r.content + event.text }));
          } else if (event.type === 'speech') {
            patch(replyKey, (r) => ({ ...r, speech: [...(r.speech ?? []), event.id] }));
          } else if (event.type === 'done') {
            patch(replyKey, (r) => ({ ...r, id: event.message.id, at: event.message.createdAt, content: event.message.content, model: event.message.model, taskClass: event.message.taskClass, steppedFrom: event.message.steppedFrom ?? null, actions: event.message.actions, errand: event.message.errand ?? null, routine: event.message.routine ?? null, web: event.message.web ?? null, webStep: null, pending: false }));
            activity.current?.();
          } else if (event.type === 'memory') {
            patch(replyKey, (r) => ({ ...r, changes: event.changes }));
            memoryChanged();
          } else if (event.type === 'error') {
            patch(replyKey, (r) => ({ ...r, pending: false, error: event.message }));
          }
        });
      } catch (err) {
        patch(replyKey, (r) => ({ ...r, pending: false, error: errorText(err) }));
      } finally {
        patch(replyKey, (r) => (r.pending ? { ...r, pending: false, error: r.error ?? (r.content ? null : 'The reply was cut off.') } : r));
        setBusy(false);
      }
    },
    [memoryChanged, patch],
  );

  /** Says something into now. Returns the key of the reply row, or null if nothing was sent. */
  const say = useCallback(
    (raw: string, options: { files?: FileInfo[]; about?: About | null; brief?: boolean; review?: boolean; speak?: boolean } = {}): string | null => {
      const typed = raw.trim();
      if (!typed || busy) return null;
      const text = options.about ? `About this, from ${options.about.when}: "${options.about.excerpt}"\n\n${typed}` : typed;
      const files = options.files ?? [];
      const mine = blank('user', text, files.map((f) => ({ id: f.id, name: f.name })));
      const reply = blank('assistant');
      // Asked from the command bar, it says for itself whether to speak; from here, the switch decides.
      const speak = options.speak ?? (speakOn && voice.hasVoice);
      if (options.speak === undefined) {
        voice.stopPlaying();
        aloud.current = speak ? { key: reply.key, n: 0 } : null;
      }
      setRows((all) => [...all, mine, reply]);
      void run({ conversationId: convRef.current ?? undefined, text, taskClass, web: options.brief || options.review ? undefined : web, timezone: deviceZone(), fileIds: files.length ? files.map((f) => f.id) : undefined, brief: options.brief || undefined, review: options.review || undefined, speak: speak || undefined, entityId: options.brief || options.review ? undefined : scope?.id }, reply.key, mine.key);
      return reply.key;
    },
    [busy, run, taskClass, scope, web, speakOn, voice.hasVoice, voice.stopPlaying],
  );

  // A review asked for on the Atlas is said here, so it lands on the timeline like anything else.
  // Bringing one reply into view: from a nudge's "Read", or from a clicked notification.
  const [flash, setFlash] = useState<string | null>(null);
  const bring = useCallback(() => {
    const id = wanted.current;
    const el = id ? threadRef.current?.querySelector<HTMLElement>(`[data-mid="${id}"]`) : null;
    if (!id || !el) return false;
    wanted.current = null;
    stickRef.current = false;
    heldUntil.current = Date.now() + 3000;
    // Jump, not glide: while a glide is still near the bottom, the Stream would pull itself back down on its next update.
    el.scrollIntoView({ block: 'start' });
    setFlash(id);
    setTimeout(() => setFlash((now) => (now === id ? null : now)), 2600);
    return true;
  }, []);
  const reveal = useCallback(
    async (messageId: string) => {
      wanted.current = messageId;
      // It may have been written since this page last loaded.
      if (!bring()) await load();
    },
    [bring, load],
  );
  useEffect(() => {
    if (wanted.current) requestAnimationFrame(() => void bring());
  }, [rows, bring]);
  const shown = useRef(0);
  useEffect(() => {
    if (!show || show.n === shown.current || !loaded) return;
    shown.current = show.n;
    if (show.messageId) void reveal(show.messageId);
  }, [show, loaded, reveal]);

  const composed = useRef(0);
  useEffect(() => {
    if (!compose || compose.n === composed.current) return;
    composed.current = compose.n;
    setDraft(compose.text);
    inputRef.current?.focus();
  }, [compose]);

  const lastReview = useRef(0);
  useEffect(() => {
    if (reviewAsk === 0 || reviewAsk === lastReview.current || !loaded) return;
    if (say('Review my week.', { review: true })) lastReview.current = reviewAsk;
  }, [reviewAsk, loaded, say]);

  // Asked on the Atlas about one entry: said here once the scope it set has arrived.
  const lastAsk = useRef(0);
  useEffect(() => {
    if (!ask || ask.n === lastAsk.current || !loaded || !scope) return;
    if (say(ask.text)) lastAsk.current = ask.n;
  }, [ask, loaded, scope, say]);

  /** Sends her off to work on it in the background. The reply comes back at once with the errand's card. */
  async function sendOff(raw: string): Promise<boolean> {
    const typed = raw.trim();
    if (!typed || busy) return false;
    setBusy(true);
    setTopError(null);
    stickRef.current = true;
    try {
      const made = await api.startErrand({ text: about ? `About this, from ${about.when}: "${about.excerpt}"\n\n${typed}` : typed, conversationId: convRef.current ?? undefined, ...(attached.length ? { fileIds: attached.map((f) => f.id) } : {}), ...(web === undefined ? {} : { web }) });
      if (chatRef.current === null && convRef.current === null) started.current?.(made.conversationId);
      convRef.current = made.conversationId;
      setRows((all) => [...all, ...[made.userMessage, made.message].map((message) => fromServer({ kind: 'message', id: message.id, at: message.createdAt, conversationId: made.conversationId, message }))]);
      return true;
    } catch (err) {
      setTopError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Turns down an offered errand: the same question, answered now. */
  function answerNow(row: MessageRow) {
    if (!row.id || busy) return;
    const reply = blank('assistant');
    setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
    if (presenceKey === row.key) setPresenceKey(reply.key);
    void run({ retryOf: row.id, direct: true, taskClass }, reply.key, null);
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (uploading > 0) return;
    if (background) {
      void sendOff(draft).then((sent) => {
        if (!sent) return;
        setDraft('');
        setAttached([]);
        setAbout(null);
        setBackground(false);
      });
      return;
    }
    if (say(draft, { files: attached, about })) {
      setDraft('');
      setAttached([]);
      setAbout(null);
    }
  }

  function allowPrivate(row: MessageRow) {
    if (!row.id || busy) return;
    const reply = blank('assistant');
    setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
    if (presenceKey === row.key) setPresenceKey(reply.key);
    void run({ retryOf: row.id, allowPrivate: true, taskClass }, reply.key, null);
  }

  /** Allows one person or topic for good, then answers again. Off the web, so the allowance can apply. */
  async function allowTopic(row: MessageRow, topic: { id: string; name: string }) {
    if (!row.id || busy) return;
    try {
      await api.updateEntity(topic.id, { alwaysAllow: true });
    } catch (err) {
      patch(row.key, (r) => ({ ...r, error: errorText(err) }));
      return;
    }
    const reply = blank('assistant');
    setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
    if (presenceKey === row.key) setPresenceKey(reply.key);
    void run({ retryOf: row.id, web: false, taskClass }, reply.key, null);
  }

  async function learnFrom(row: { key: string; id: string }) {
    setLearning(row.key);
    try {
      const before = (await api.tidy()).suggestions.length;
      const found = (await api.learnFromFile(row.id)).suggestions.length - before;
      setLearned((all) => ({ ...all, [row.key]: found > 0 ? `${found} to review under Me` : 'Nothing new to remember' }));
    } catch (err) {
      setLearned((all) => ({ ...all, [row.key]: errorText(err) }));
    } finally {
      setLearning(null);
    }
  }

  async function undo(row: MessageRow, change: MemoryChange) {
    try {
      if (change.action === 'add') await api.deleteFact(change.fact.id);
      else if (change.action === 'forget') await api.restoreFact(change.fact.id);
      else {
        const previous = change.fact.history.find((h) => h.previousText)?.previousText;
        if (previous) await api.updateFact(change.fact.id, { text: previous });
      }
      patch(row.key, (r) => ({ ...r, undone: [...r.undone, change.fact.id] }));
      memoryChanged();
    } catch (err) {
      setTopError(errorText(err));
    }
  }

  async function upload(list: FileList | File[]) {
    const picked = Array.from(list).slice(0, 5);
    if (picked.length === 0) return;
    setTopError(null);
    setUploading((n) => n + picked.length);
    for (const f of picked) {
      try {
        const info = await api.uploadFile(f, f.name);
        stickRef.current = true;
        setRows((all) => [...all, { kind: 'file', key: `file-${info.id}`, id: info.id, at: info.createdAt, file: info }]);
        setAttached((all) => (all.length < 5 ? [...all, info] : all));
      } catch (err) {
        setTopError(`${f.name}: ${errorText(err)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    inputRef.current?.focus();
  }

  async function removeFile(row: FileRow) {
    try {
      await api.deleteFile(row.id);
      setRows((all) => all.filter((r) => r.key !== row.key).map((r) => (r.kind === 'message' ? { ...r, files: r.files.filter((f) => f.id !== row.id) } : r)));
      setAttached((all) => all.filter((f) => f.id !== row.id));
    } catch (err) {
      setTopError(errorText(err));
    } finally {
      setConfirmDelete(null);
    }
  }

  async function loadEarlier() {
    const first = rows[0];
    if (!first || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.stream(first.at);
      const have = new Set(rows.map((r) => r.key));
      anchorRef.current = threadRef.current?.scrollHeight ?? null;
      stickRef.current = false;
      setRows((all) => [...page.items.map(fromServer).filter((r) => !have.has(r.key)), ...all]);
      setHasMore(page.hasMore);
    } catch (err) {
      setTopError(errorText(err));
    } finally {
      setLoadingMore(false);
    }
  }

  function talkInto(row: Row) {
    const excerpt = row.kind === 'message' ? row.content : row.kind === 'memory' ? row.text : `the file ${row.file.name}`;
    setAbout({ when: `${dayLabel(row.at).title.toLowerCase()} at ${timeOf(row.at)}`, excerpt: excerptOf(excerpt) });
    if (row.kind === 'file') setAttached((all) => (all.some((f) => f.id === row.id) || all.length >= 5 ? all : [...all, row.file]));
    inputRef.current?.focus();
  }

  function startFresh() {
    convRef.current = null;
    freshRef.current = true;
    inputRef.current?.focus();
    setTopError(null);
    setFreshNote(true);
  }
  const [freshNote, setFreshNote] = useState(false);
  useEffect(() => {
    if (busy) setFreshNote(false);
  }, [busy]);
  const busyOut = useRef(onBusy);
  busyOut.current = onBusy;
  useEffect(() => {
    busyOut.current?.(busy);
  }, [busy]);

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
  }

  const lastMessageKey = [...rows].reverse().find((r) => r.kind === 'message')?.key;
  const presenceRow = rows.find((r): r is MessageRow => r.kind === 'message' && r.key === presenceKey) ?? null;

  return (
    <section
      className={`stream${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {chat && (
        <header className="chat-head">
          <h1>{chat.title || 'New chat'}</h1>
          <span className="hint">{chat.id ? 'Only this conversation. I still know everything in your memory.' : 'A fresh conversation. I still know everything in your memory.'}</span>
        </header>
      )}
      {!chat && (
        <header className="chat-head today">
          <div>
            <h1>Today</h1>
            <span className="hint">Your day as it happens, in order.</span>
          </div>
          <div className="chat-head-actions">
            {rows.some((r) => r.kind === 'message') && !freshNote && (
              <button type="button" className="btn ghost sm" onClick={startFresh} disabled={busy} title="Your next message starts a new thread; I still remember what I know.">
                New thread
              </button>
            )}
            <button type="button" className="btn ghost sm" onClick={() => say('Give me my brief.', { brief: true })} disabled={busy} title="What is due soon and what changed lately in your connected sources">
              Brief me
            </button>
          </div>
        </header>
      )}
      {!chat && <Nudges active={active} onFresh={() => void load()} onRead={(n) => n.messageId && void reveal(n.messageId)} onAsk={(n) => void say(n.kind === 'notice' ? `You noticed: “${n.title}”. Tell me more and what you would do.` : `What should I know about “${n.title.replace(/^(?:Overdue|Due soon): /, '').replace(/ starts at .*$/, '')}”?`)} busy={busy} />}
      <div
        className="thread"
        ref={threadRef}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {loaded && rows.length === 0 && (
          <div className="empty">
            <h1>What&apos;s on your mind, {user.name}?</h1>
            <p className="lede">This is your day as it happens: what you tell me, what I keep, the files you hand me. Start anywhere.</p>
          </div>
        )}
        {hasMore && (
          <button className="chip earlier" onClick={() => void loadEarlier()} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Show earlier'}
          </button>
        )}
        {rows.map((row, i) => {
          const newDay = i === 0 || dayKey(rows[i - 1]!.at) !== dayKey(row.at);
          const label = newDay ? dayLabel(row.at) : null;
          const tone = row.kind === 'memory' ? 'gold' : row.kind === 'file' ? 'lapis' : row.role === 'assistant' ? 'clay' : 'muted';
          return (
            <Fragment key={row.key}>
              {label && (
                <div className="day">
                  <h2>{label.title}</h2>
                  <span>{label.sub}</span>
                </div>
              )}
              <div className={`moment ${tone}${row.kind === 'message' && row.id && row.id === flash ? ' flash' : ''}`} data-mid={row.kind === 'message' ? (row.id ?? undefined) : undefined}>
                <time dateTime={row.at}>{timeOf(row.at)}</time>
                <div className="dotline" aria-hidden />
                <div className="body">
                  {row.kind === 'message' && (
                    <div className={`msg ${row.role}`}>
                      <div className="who">{row.role === 'user' ? 'You' : 'Nefertiti'}</div>
                      <div className="bubble">
                        {row.content ? row.role === 'assistant' ? <Formatted text={row.content} /> : row.content : row.pending ? <span className="typing">…</span> : null}
                        {row.pending && row.webStep && <div className="webstep">{row.webStep}…</div>}
                        {row.error && <p className="error" role="alert">{row.error}</p>}
                      </div>
                      {row.files.length > 0 && (
                        <div className="chips tight">
                          {row.files.map((f) => (
                            <a key={f.id} className="chip file" href={api.fileUrl(f.id)}>
                              {f.name}
                            </a>
                          ))}
                        </div>
                      )}
                      {row.role === 'assistant' && (row.model || row.notice) && (
                        <div className="meta">
                          {row.model && (
                            <span>
                              {shortModel(row.model)}
                              {classLabel(row.taskClass, row.steppedFrom)}
                            </span>
                          )}
                          {row.notice && <span> · {row.notice}</span>}
                        </div>
                      )}
                      {row.role === 'assistant' && row.web && !row.pending && <Sources web={row.web} />}
                      {row.role === 'assistant' && row.withheldPrivate > 0 && !row.pending && (
                        <div className="gate">
                          <span>
                            I held back {row.withheldPrivate} private {row.withheldPrivate === 1 ? 'memory or note' : 'memories or notes'} for this answer.{row.web ? ' Using them means answering again without the web.' : ''}
                          </span>
                          {row.key === lastMessageKey && row.id && (
                            <span className="gate-choices">
                              <button className="chip gold" disabled={busy} onClick={() => allowPrivate(row)}>
                                Use {row.withheldPrivate === 1 ? 'it' : 'them'} this once
                              </button>
                              {row.withheldTopics.map((t) => (
                                <button key={t.id} className="chip" disabled={busy} title={`From now on, use private memories and notes that name ${t.name} whenever they are relevant, without asking. Undo it under Me.`} onClick={() => void allowTopic(row, t)}>
                                  Always for {t.name}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                      )}
                      <ActionCards actions={row.actions} onChange={(next) => patch(row.key, (r) => ({ ...r, actions: r.actions.map((a) => (a.id === next.id ? next : a)) }))} />
                      {row.errand && (
                        <ErrandCard
                          errand={row.errand}
                          busy={busy}
                          // Accepting an offer changes what the reply says, here as on the server.
                          onChange={(next) => patch(row.key, (r) => ({ ...r, errand: next, content: r.errand?.status === 'offered' && next.status !== 'offered' && next.status !== 'stopped' ? ERRAND_STARTED_TEXT : r.content }))}
                          onAnswerNow={() => answerNow(row)}
                          onFinished={() => void load()}
                        />
                      )}
                      {row.routine && (
                        <RoutineCard
                          routine={row.routine}
                          busy={busy}
                          // Saving changes what the reply says, here as on the server.
                          onChange={(next) => patch(row.key, (r) => ({ ...r, routine: next, content: next.status === 'saved' ? ROUTINE_SAVED_TEXT : r.content }))}
                          onJustOnce={() => answerNow(row)}
                        />
                      )}
                      {row.changes.map((change) => (
                        <div key={change.fact.id + change.action} className="memchip">
                          <span>
                            <b>{VERB[change.action]}:</b> {change.fact.text}
                            {change.fact.sensitivity === 'private' && <span className="tag private">private</span>}
                          </span>
                          {row.undone.includes(change.fact.id) ? (
                            <span className="hint">Undone</span>
                          ) : (
                            <button className="chip" onClick={() => void undo(row, change)}>
                              Undo
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {row.kind === 'memory' && (
                    <div className="memchip">
                      <span>
                        <b>{row.change}:</b> {row.text}
                        {row.sensitivity === 'private' && <span className="tag private">private</span>}
                        {row.previousText && <span className="was">Was: {row.previousText}</span>}
                      </span>
                    </div>
                  )}
                  {row.kind === 'file' && (
                    <div className="filecard">
                      <div>
                        <div className="who">File</div>
                        <div className="fname">{row.file.name}</div>
                        <div className="src">
                          {sizeOf(row.file.size)} · {row.file.textChars > 0 ? `I can read it (${row.file.textChars.toLocaleString()} characters)` : 'Stored, but I cannot read this type yet'}
                        </div>
                      </div>
                      <div className="chips tight">
                        <a className="chip" href={api.fileUrl(row.id)}>
                          Download
                        </a>
                        {row.file.textChars > 0 && (
                          <button className="chip" disabled={learning === row.key} title="I read this file for things worth remembering. Each one is a suggestion under Me → Memory; nothing is remembered until you accept it." onClick={() => void learnFrom(row)}>
                            {learning === row.key ? 'Reading…' : learned[row.key] ?? 'Find things to remember'}
                          </button>
                        )}
                        {confirmDelete === row.key ? (
                          <>
                            <button className="chip danger" onClick={() => void removeFile(row)}>
                              Delete for good
                            </button>
                            <button className="chip" onClick={() => setConfirmDelete(null)}>
                              Keep
                            </button>
                          </>
                        ) : (
                          <button className="chip" onClick={() => setConfirmDelete(row.key)}>
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {!(row.kind === 'message' && (row.pending || !row.content)) && (
                    <button className="into" onClick={() => talkInto(row)}>
                      Talk into this
                    </button>
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}
        {rows.length > 0 && (
          <div className="nowline" aria-hidden>
            <span>Now</span>
            <i />
          </div>
        )}
      </div>

      {topError && <p className="error center" role="alert">{topError}</p>}

      <form className="composer" onSubmit={submit}>
        <div
          className="composer-grip"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the message field. Arrow up makes it taller, arrow down shorter."
          title="Drag to resize. Double-click to reset."
          tabIndex={0}
          onPointerDown={(e) => {
            if (!inputRef.current) return;
            dragFrom.current = { y: e.clientY, height: inputRef.current.offsetHeight };
            e.currentTarget.setPointerCapture(e.pointerId);
            e.preventDefault();
          }}
          onPointerMove={(e) => {
            if (dragFrom.current) keepFieldHeight(dragFrom.current.height + dragFrom.current.y - e.clientY);
          }}
          onPointerUp={() => (dragFrom.current = null)}
          onPointerCancel={() => (dragFrom.current = null)}
          onDoubleClick={() => keepFieldHeight(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            keepFieldHeight((inputRef.current?.offsetHeight ?? 0) + (e.key === 'ArrowUp' ? FIELD_STEP : -FIELD_STEP));
          }}
        />
        {(about || scope || attached.length > 0 || uploading > 0 || freshNote) && (
          <div className="chips tight">
            {scope && (
              <span className="chip about">
                About {scope.name}
                <button type="button" aria-label={`Stop talking about ${scope.name}`} onClick={onClearScope}>
                  ×
                </button>
              </span>
            )}
            {about && (
              <span className="chip about">
                Into {about.when}: “{about.excerpt.slice(0, 60)}
                {about.excerpt.length > 60 ? '…' : ''}”
                <button type="button" aria-label="Stop talking into that moment" onClick={() => setAbout(null)}>
                  ×
                </button>
              </span>
            )}
            {attached.map((f) => (
              <span key={f.id} className="chip file">
                {f.name}
                <button type="button" aria-label={`Do not send ${f.name}`} onClick={() => setAttached((all) => all.filter((x) => x.id !== f.id))}>
                  ×
                </button>
              </span>
            ))}
            {uploading > 0 && <span className="hint">Reading {uploading === 1 ? 'a file' : `${uploading} files`}…</span>}
            {freshNote && <span className="hint">Your next message starts a new thread; I still remember what I know.</span>}
          </div>
        )}
        <div className="composer-box">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder={about ? 'Say something about that moment…' : scope ? `Ask about ${scope.name}…` : chat ? (chat.id ? 'Carry on this conversation…' : 'Start a new conversation…') : 'Tell me something, ask, or drop a file…'}
          rows={2}
          aria-label="Message"
          autoFocus
        />
        <div className="composer-row">
          <input ref={pickerRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ''; }} />
          <button type="button" className="icon-btn" onClick={() => pickerRef.current?.click()} disabled={uploading > 0} aria-label="Add a file" title="Add a file">
            <Icon name="attach" />
          </button>
          <label className="pick">
            Model
            <select value={taskClass} onChange={(e) => setTaskClass(e.target.value as typeof taskClass)}>
              {CLASSES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {webOn && (
            <label className="pick" title="Auto: I use the web when the question needs it. A reply that uses the web never sees private memories and cannot propose actions.">
              Web
              <select value={webChoice} onChange={(e) => setWebChoice(e.target.value as typeof webChoice)}>
                <option value="auto">Auto</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </label>
          )}
          <button
            type="button"
            className={`pick toggle${background ? ' on' : ''}`}
            aria-pressed={background}
            onClick={() => setBackground((on) => !on)}
            title={'I work on it for a few minutes and notify you when it is done. Good for research, and for going through a lot of your own things.'}
          >
            In the background
          </button>
          {voice.available && voice.hasVoice && (
            <label className="pick check" title="I read each reply aloud while I write it. Each spoken reply is sent to the speech service and costs a little.">
              <input type="checkbox" checked={speakOn} onChange={(e) => chooseSpeak(e.target.checked)} />
              Speak replies
            </label>
          )}
          {voice.speaking && !presenceOpen && (
            <button type="button" className="pick toggle" onClick={() => { aloud.current = null; voice.stopPlaying(); }}>
              Stop speaking
            </button>
          )}
          <button className="btn send" disabled={busy || uploading > 0 || !draft.trim()} aria-label={busy ? 'Thinking' : 'Send'} title={busy ? 'Thinking…' : 'Send'}>
            {busy ? <span className="typing">…</span> : <Icon name="send" />}
          </button>
        </div>
        </div>
      </form>

      {voice.error && !presenceOpen && <p className="error" role="alert">{voice.error}</p>}
      {dragging && <div className="dropnote">Drop to hand me the file</div>}

      <Presence
        open={presenceOpen}
        onClose={onPresenceClose}
        userName={user.name}
        busy={busy}
        reply={presenceRow}
        onAsk={(text, spoken) => {
          const key = say(text, { speak: Boolean(spoken) });
          if (key) setPresenceKey(key);
          return Boolean(key);
        }}
        onAllowPrivate={allowPrivate}
        onAllowTopic={(row, topic) => void allowTopic(row, topic)}
      />
    </section>
  );
}
