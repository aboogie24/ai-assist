import type { Client, Nudge } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { noteNudges } from './notify';

/** What she has raised on her own. Checked each minute while the app is open; `onFresh` runs when a brief or review arrives. */
export function useNudges(api: Client, onFresh: () => void) {
  const [list, setList] = useState<Nudge[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef(onFresh);
  fresh.current = onFresh;

  const load = useCallback(async () => {
    try {
      const next = await api.nudges();
      if (seen.current && next.some((n) => n.messageId && !seen.current!.has(n.id))) fresh.current();
      seen.current = new Set(next.map((n) => n.id));
      setList(next);
      // With the app in front the cards show them; behind, each new one becomes a notification.
      void noteNudges(next, AppState.currentState === 'active').catch(() => {});
    } catch {
      // A missed check tries again in a minute.
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    // Coming back to the app: check at once, not up to a minute later.
    const sub = AppState.addEventListener('change', (state) => (state === 'active' ? void load() : undefined));
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [load]);

  const dismiss = useCallback(
    (id: string) => {
      setList((all) => (id === 'all' ? [] : all.filter((n) => n.id !== id)));
      api.dismissNudge(id).catch(() => void load());
    },
    [api, load],
  );

  return { list, dismiss };
}
export type NudgeControls = ReturnType<typeof useNudges>;
