import type { Client, Nudge } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';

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
    } catch {
      // A missed check tries again in a minute.
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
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
