import { ERRAND_STARTED_TEXT, ROUTINE_SAVED_TEXT, type Routine, type RoutinePatch, type Action, type ChatInput, type Client, type Errand, type MemoryChange, type StreamItem, type TaskClass } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';

/** A message on the timeline, loaded from the server or being written right now. */
export interface MessageRow {
  kind: 'message';
  key: string;
  at: string;
  id: string | null;
  conversationId: string | null;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  taskClass: TaskClass | null;
  /** The class this reply started on, when it was handed to a stronger model part-way. */
  steppedFrom: TaskClass | null;
  /** True from the moment a reply is handed up until it is finished. */
  stepping?: boolean;
  withheldPrivate: number;
  /** Who and what the held-back ones name; each can be allowed for good. */
  withheldTopics: { id: string; name: string }[];
  notice: string | null;
  files: { id: string; name: string }[];
  changes: MemoryChange[];
  /** What this reply proposed to do. Nothing happens until one is confirmed. */
  actions: Action[];
  /** The errand this reply offered or started: work she does in the background. */
  errand: Errand | null;
  /** The routine this reply offered. */
  routine: Routine | null;
  /** She answered without the web and said this one needed it. */
  webWanted: boolean;
  /** Stretches of this reply to play aloud, in order, when the question was spoken. */
  speech?: string[];
  pending: boolean;
  error: string | null;
}
export type MemoryRow = Extract<StreamItem, { kind: 'memory' }> & { key: string };
export type FileRow = Extract<StreamItem, { kind: 'file' }> & { key: string };
export type Row = MessageRow | MemoryRow | FileRow;

let counter = 0;
const blank = (role: MessageRow['role'], content = ''): MessageRow => ({
  kind: 'message',
  key: `local-${Date.now()}-${counter++}`,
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
  files: [],
  changes: [],
  actions: [],
  errand: null,
  routine: null,
  webWanted: false,
  pending: role === 'assistant',
  error: null,
});

const fromServer = (item: StreamItem): Row =>
  item.kind === 'message'
    ? {
        ...blank(item.message.role, item.message.content),
        key: item.id,
        at: item.at,
        id: item.id,
        conversationId: item.conversationId,
        model: item.message.model,
        taskClass: item.message.taskClass,
        steppedFrom: item.message.steppedFrom ?? null,
        withheldPrivate: item.message.withheldPrivate,
        withheldTopics: item.message.withheldTopics ?? [],
        files: item.message.files,
        actions: item.message.actions ?? [],
        errand: item.message.errand ?? null,
        routine: item.message.routine ?? null,
        webWanted: item.message.webWanted ?? false,
        pending: false,
      }
    : { ...item, key: `${item.kind}-${item.id}` };

/** Same rule as the web app: a thread is picked up again if its last message is newer than this. */
const CONTINUE_WITHIN_MS = 6 * 3_600_000;
/** This phone's time zone, so "tomorrow at 3" means the owner's 3. */
const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};
const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.');

/** The timeline and the conversation, shared by the Presence and Stream screens. */
export function useTalk(api: Client) {
  const [rows, setRows] = useState<Row[]>([]);
  const freshRef = useRef(false);
  const [hasMore, setHasMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conv = useRef<string | null>(null);
  /** Web access is switched on and the server can do it: the Web chip and the "Search the web" button are offered. */
  const [webOk, setWebOk] = useState(false);
  /** The Atlas entity the conversation is about, if any. What mentions it comes first in what she is given. */
  const [scope, setScope] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const page = await api.stream();
      const next = page.items.map(fromServer);
      setRows(next);
      setHasMore(page.hasMore);
      const last = [...next].reverse().find((r): r is MessageRow => r.kind === 'message');
      // A new thread that was asked for and not yet started stays new when the day is read again.
      if (!freshRef.current) conv.current = last && Date.now() - new Date(last.at).getTime() < CONTINUE_WITHIN_MS ? last.conversationId : null;
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoaded(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api.webAccess().then((w) => setWebOk(w.enabled && w.available), () => setWebOk(false));
  }, [api]);

  const patch = useCallback((key: string, change: (row: MessageRow) => MessageRow) => {
    setRows((all) => all.map((r) => (r.key === key && r.kind === 'message' ? change(r) : r)));
  }, []);

  const run = useCallback(
    async (input: ChatInput, replyKey: string, userKey: string | null) => {
      setBusy(true);
      setError(null);
      try {
        await api.chat(input, (event) => {
          if (event.type === 'meta') {
            conv.current = event.conversationId;
            if (userKey && event.userMessageId) patch(userKey, (r) => ({ ...r, id: event.userMessageId, conversationId: event.conversationId }));
            patch(replyKey, (r) => ({ ...r, conversationId: event.conversationId, model: event.model, taskClass: event.taskClass, withheldPrivate: event.withheldPrivate, withheldTopics: event.withheldTopics ?? [], notice: event.notice }));
          } else if (event.type === 'stepup') {
            patch(replyKey, (r) => ({ ...r, steppedFrom: r.taskClass, taskClass: event.taskClass, model: event.model, stepping: true }));
          } else if (event.type === 'delta') {
            patch(replyKey, (r) => ({ ...r, content: r.content + event.text }));
          } else if (event.type === 'speech') {
            patch(replyKey, (r) => ({ ...r, speech: [...(r.speech ?? []), event.id] }));
          } else if (event.type === 'done') {
            patch(replyKey, (r) => ({ ...r, id: event.message.id, at: event.message.createdAt, content: event.message.content, model: event.message.model, taskClass: event.message.taskClass, steppedFrom: event.message.steppedFrom ?? null, stepping: false, actions: event.message.actions ?? [], errand: event.message.errand ?? null, routine: event.message.routine ?? null, webWanted: event.message.webWanted ?? false, pending: false }));
          } else if (event.type === 'memory') {
            patch(replyKey, (r) => ({ ...r, changes: event.changes }));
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
    [api, patch],
  );

  /** Says something into now. Returns the key of the reply row, or null if nothing was sent. */
  const say = useCallback(
    (raw: string, options: { review?: boolean; brief?: boolean; speak?: boolean; web?: boolean; entity?: { id: string; name: string } } = {}): string | null => {
      const text = raw.trim();
      if (!text || busy) return null;
      const mine = blank('user', text);
      const reply = blank('assistant');
      setRows((all) => [...all, mine, reply]);
      void run({ conversationId: conv.current ?? undefined, text, timezone: deviceZone(), review: options.review || undefined, brief: options.brief || undefined, speak: options.speak || undefined, web: options.brief ? undefined : options.web || undefined, entityId: options.review || options.brief ? undefined : (options.entity ?? scope)?.id }, reply.key, mine.key);
      freshRef.current = false;
      setFresh(false);
      return reply.key;
    },
    [busy, run, scope],
  );

  /** The next thing said starts a conversation of its own instead of carrying on the last one. */
  const [fresh, setFresh] = useState(false);
  const newThread = useCallback(() => {
    conv.current = null;
    freshRef.current = true;
    setFresh(true);
  }, []);

  /** Regenerates a reply with the private memories it held back. Returns the new reply's key. */
  const allowPrivate = useCallback(
    (row: MessageRow): string | null => {
      if (!row.id || busy) return null;
      const reply = blank('assistant');
      setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
      void run({ retryOf: row.id, allowPrivate: true }, reply.key, null);
      return reply.key;
    },
    [busy, run],
  );

  /** Confirms or cancels something she proposed. Confirming is the only thing that makes it happen. */
  const decide = useCallback(
    async (rowKey: string, actionId: string, confirm: boolean, always = false) => {
      try {
        const next = await (confirm ? api.confirmAction(actionId, always) : api.cancelAction(actionId));
        patch(rowKey, (r) => ({ ...r, actions: r.actions.map((a) => (a.id === next.id ? next : a)) }));
      } catch (err) {
        setError(errorText(err));
      }
    },
    [api, patch],
  );

  /** Takes back the standing permission an action ran under or made: she asks again from the next time on. */
  const askAgain = useCallback(
    async (rowKey: string, actionId: string, allowanceId: string) => {
      try {
        await api.deleteAllowance(allowanceId);
        patch(rowKey, (r) => ({ ...r, actions: r.actions.map((a) => (a.id === actionId ? { ...a, allowanceId: null } : a)) }));
      } catch (err) {
        setError(errorText(err));
      }
    },
    [api, patch],
  );

  /** Sends her off to work on something in the background. The reply comes back at once, carrying the errand. */
  const sendOff = useCallback(
    async (raw: string, web = false): Promise<boolean> => {
      const text = raw.trim();
      if (!text || busy) return false;
      setBusy(true);
      setError(null);
      try {
        const made = await api.startErrand({ text, conversationId: conv.current ?? undefined, web: web || undefined });
        conv.current = made.conversationId;
        setRows((all) => [...all, ...[made.userMessage, made.message].map((message) => fromServer({ kind: 'message', id: message.id, at: message.createdAt, conversationId: made.conversationId, message }))]);
        return true;
      } catch (err) {
        setError(errorText(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api, busy],
  );

  // Accepting an offer changes what the reply says, here as on the server.
  const showErrand = useCallback(
    (next: Errand) =>
      setRows((all) => all.map((r) => (r.kind === 'message' && r.errand?.id === next.id ? { ...r, errand: next, content: r.errand.status === 'offered' && next.status !== 'offered' && next.status !== 'stopped' ? ERRAND_STARTED_TEXT : r.content } : r))),
    [],
  );
  /** Starts an errand she offered, or stops one. */
  const errandAct = useCallback(
    async (id: string, what: 'start' | 'stop') => {
      try {
        showErrand(await (what === 'start' ? api.acceptErrand(id) : api.stopErrand(id)));
      } catch (err) {
        setError(errorText(err));
      }
    },
    [api, showErrand],
  );
  /** Saves a routine she offered, with the time as it stands on the card. */
  const saveRoutine = useCallback(
    async (id: string, when: RoutinePatch) => {
      try {
        const saved = await api.saveRoutine(id, when);
        setRows((all) => all.map((r) => (r.kind === 'message' && r.routine?.id === id ? { ...r, routine: saved, content: ROUTINE_SAVED_TEXT } : r)));
      } catch (err) {
        setError(errorText(err));
      }
    },
    [api],
  );
  /** Makes a finished errand a routine, so it runs again at a set time. */
  const repeatErrand = useCallback(
    async (errand: Errand, when: Pick<Routine, 'cadence' | 'weekday' | 'at'>) => {
      try {
        const made = await api.addRoutine({ fromErrand: errand.id, ...when });
        showErrand({ ...errand, routineId: made.id });
      } catch (err) {
        setError(errorText(err));
      }
    },
    [api, showErrand],
  );
  /** Turns down an offered errand: the same question, answered now. Returns the new reply's key. */
  const answerNow = useCallback(
    (row: MessageRow): string | null => {
      if (!row.id || busy) return null;
      const reply = blank('assistant');
      setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
      void run({ retryOf: row.id, direct: true }, reply.key, null);
      return reply.key;
    },
    [busy, run],
  );

  /** The same question again, this time searched on the web. Returns the new reply's key. */
  const searchWeb = useCallback(
    (row: MessageRow): string | null => {
      if (!row.id || busy) return null;
      const reply = blank('assistant');
      setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
      void run({ retryOf: row.id, web: true, timezone: deviceZone() }, reply.key, null);
      return reply.key;
    },
    [busy, run],
  );

  // While an errand is under way, ask how it is going every few seconds; when one ends, fetch its result.
  const liveErrands = rows.flatMap((r) => (r.kind === 'message' && r.errand && (r.errand.status === 'queued' || r.errand.status === 'running') ? [r.errand.id] : [])).join(',');
  useEffect(() => {
    if (!liveErrands) return;
    const timer = setInterval(() => {
      for (const id of liveErrands.split(',')) {
        api.errand(id).then(
          (next) => {
            showErrand(next);
            if (next.status === 'done' || next.status === 'failed') void load();
          },
          () => {},
        );
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [api, liveErrands, showErrand, load]);

  const loadEarlier = useCallback(async () => {
    const first = rows[0];
    if (!first) return;
    try {
      const page = await api.stream(first.at);
      const have = new Set(rows.map((r) => r.key));
      setRows((all) => [...page.items.map(fromServer).filter((r) => !have.has(r.key)), ...all]);
      setHasMore(page.hasMore);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api, rows]);

  /** Allows one person or topic for good, then answers again off the web. Returns the new reply's key. */
  const allowTopic = useCallback(
    async (row: MessageRow, topic: { id: string; name: string }): Promise<string | null> => {
      if (!row.id || busy) return null;
      try {
        await api.updateEntity(topic.id, { alwaysAllow: true });
      } catch (err) {
        setError(errorText(err));
        return null;
      }
      const reply = blank('assistant');
      setRows((all) => all.map((r) => (r.key === row.key ? reply : r)));
      void run({ retryOf: row.id, web: false }, reply.key, null);
      return reply.key;
    },
    [busy, run],
  );

  return { rows, hasMore, loaded, busy, error, webOk, scope, setScope, say, fresh, newThread, sendOff, errandAct, answerNow, searchWeb, saveRoutine, repeatErrand, allowPrivate, allowTopic, decide, askAgain, loadEarlier, reload: load };
}
export type Talk = ReturnType<typeof useTalk>;
