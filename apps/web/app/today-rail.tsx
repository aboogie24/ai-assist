'use client';

import type { ScheduleItem, Task } from '@ai-assist/core';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const TASKS_SHOWN = 6;

/** When a task is due, said the short way, and whether that has passed. */
function due(task: Task, now: Date): { text: string; late: boolean } | null {
  if (!task.dueAt) return null;
  const d = new Date(task.dueAt);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - startOfToday) / 86_400_000);
  const late = task.allDay ? days < 0 : d.getTime() < now.getTime();
  if (days < 0) return { text: 'Overdue', late: true };
  if (days === 0) return { text: task.allDay ? 'Today' : clock(d), late };
  if (days === 1) return { text: 'Tomorrow', late: false };
  if (days < 7) return { text: d.toLocaleDateString([], { weekday: 'short' }), late: false };
  return { text: d.toLocaleDateString([], { month: 'short', day: 'numeric' }), late: false };
}

/** Beside the whole-day Stream on a wide screen: what today holds, and the tasks still open. */
export function TodayRail({ active, refresh, onOpenSchedule }: { active: boolean; refresh: number; onOpenSchedule: () => void }) {
  const [items, setItems] = useState<ScheduleItem[] | null>(null);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const to = new Date(from.getTime() + 86_400_000);
    api.schedule(from, to).then(setItems, () => setItems([]));
    api.tasks('open').then((page) => setTasks(page.tasks), () => setTasks([]));
  }, []);
  useEffect(() => {
    if (active) load();
  }, [active, refresh, load]);

  async function finish(task: Task) {
    setError(null);
    try {
      setTasks((await api.setTask(task.id, { state: 'done' })).tasks.filter((t) => t.state === 'open'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save.');
    }
  }

  const now = new Date();
  const today = (items ?? []).filter((i) => !i.done).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.dueAt.localeCompare(b.dueAt));
  const open = (tasks ?? [])
    .filter((t) => t.state === 'open')
    .sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));

  return (
    <aside className="rail" aria-label="Today at a glance">
      <section>
        <div className="rail-head">
          <h2>Schedule</h2>
          <button className="link" onClick={onOpenSchedule}>
            Open
          </button>
        </div>
        {items === null ? (
          <p className="hint">Reading your day…</p>
        ) : today.length === 0 ? (
          <p className="hint">Nothing on the calendar today.</p>
        ) : (
          <ul className="rail-list">
            {today.map((i) => (
              <li key={i.id}>
                <time className={!i.allDay && new Date(i.endAt ?? i.dueAt).getTime() < now.getTime() ? 'past' : undefined}>{i.allDay ? 'All day' : clock(new Date(i.dueAt))}</time>
                <span>{i.title}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <div className="rail-head">
          <h2>Tasks</h2>
          {open.length > TASKS_SHOWN && <span className="hint">{open.length} open</span>}
        </div>
        {tasks === null ? (
          <p className="hint">Reading your tasks…</p>
        ) : open.length === 0 ? (
          <p className="hint">No open tasks. Ask me to remind you of something and it lands here.</p>
        ) : (
          <ul className="rail-list tasks">
            {open.slice(0, TASKS_SHOWN).map((t) => {
              const when = due(t, now);
              return (
                <li key={t.id}>
                  <label>
                    <input type="checkbox" onChange={() => void finish(t)} aria-label={`Mark done: ${t.text}`} />
                    <span>{t.text}</span>
                  </label>
                  {when && <time className={when.late ? 'late' : undefined}>{when.text}</time>}
                </li>
              );
            })}
          </ul>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
    </aside>
  );
}
