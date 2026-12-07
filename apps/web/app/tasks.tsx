'use client';

import type { Task, TaskPatch, TaskRepeat } from '@ai-assist/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from './api';

// Her task list as the owner sees and changes it by hand: the panel beside the Schedule, and the dialog for one task.

const pad = (n: number) => String(n).padStart(2, '0');
const dateField = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeField = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** When a task is due, in a few words: "Fri 9:00 AM", "Dec 4", "Today". */
export function dueText(t: Task, now = new Date()): string {
  if (!t.dueAt) return t.remindAt ? `remind ${new Date(t.remindAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '';
  const d = new Date(t.dueAt);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return t.allDay ? day : `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/** Past its time: a timed task once the time has gone, a day once the day is over. */
export const isLate = (t: Task, now = new Date()) => Boolean(t.dueAt) && (t.allDay ? startOfDay(new Date(t.dueAt!)) < startOfDay(now) : new Date(t.dueAt!).getTime() < now.getTime());
const isToday = (t: Task, now: Date) => Boolean(t.dueAt) && startOfDay(new Date(t.dueAt!)) === startOfDay(now);

/** The list beside the Schedule: overdue first, then today, what is coming, and what has no date. */
export function TasksPanel({ tasks, error, busy, onAdd, onEdit, onDone, onClose }: { tasks: Task[] | null; error: string | null; busy: boolean; onAdd: () => void; onEdit: (task: Task) => void; onDone: (task: Task) => void; onClose: () => void }) {
  const now = new Date();
  const open = tasks ?? [];
  const groups: [string, Task[]][] = [
    ['Overdue', open.filter((t) => isLate(t, now))],
    ['Today', open.filter((t) => !isLate(t, now) && isToday(t, now))],
    ['Coming up', open.filter((t) => t.dueAt && !isLate(t, now) && !isToday(t, now))],
    ['No date', open.filter((t) => !t.dueAt)],
  ];
  return (
    <aside className="sched-tasks" aria-label="Your tasks">
      <div className="panel-head">
        <h2>Tasks</h2>
        <span className="chips tight">
          <button type="button" className="chip gold" onClick={onAdd}>
            + Add
          </button>
          <button type="button" className="chip sched-tasks-close" aria-label="Close the task list" onClick={onClose}>
            ✕
          </button>
        </span>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {tasks === null && !error && <p className="hint">Reading your tasks…</p>}
      {tasks !== null && open.length === 0 && (
        <p className="hint">Nothing on your list. Add one here, or tell her: “remind me to call the bank Friday at 9”.</p>
      )}
      {groups.map(([name, list]) =>
        list.length === 0 ? null : (
          <section key={name}>
            <h3 className={name === 'Overdue' ? 'late' : undefined}>
              {name} <span>{list.length}</span>
            </h3>
            <ul>
              {list.map((t) => (
                <li key={t.id}>
                  <button type="button" className="task-tick" disabled={busy} aria-label={`Mark done: ${t.text}`} title={t.repeat === 'none' ? 'Mark done' : 'Mark done for this time'} onClick={() => onDone(t)} />
                  <button type="button" className="task-text" onClick={() => onEdit(t)}>
                    <span>{t.text}</span>
                    <span className={`hint${isLate(t, now) ? ' late' : ''}`}>
                      {[dueText(t, now), t.repeat !== 'none' ? t.repeat : '', t.dueAt || t.remindAt ? (t.remindAt ? '' : 'no reminder') : '', t.sensitivity === 'private' ? 'private' : ''].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
    </aside>
  );
}

/** Adds a task, or changes one: Escape, the close button or a click outside it cancels. */
export function TaskDialog({ task, onSaved, onClose }: { /** Null: a new task. */ task: Task | null; onSaved: (tasks: Task[]) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const due = task?.dueAt ? new Date(task.dueAt) : null;
  const [date, setDate] = useState(due ? dateField(due) : '');
  const [time, setTime] = useState(due && !task?.allDay ? timeField(due) : '');
  const [remind, setRemind] = useState(task ? Boolean(task.remindAt) : true);

  useEffect(() => {
    const el = box.current;
    if (el && !el.open) el.showModal();
    // Opening a dialog puts the keyboard on its first control, the close button: move it to the first field.
    el?.querySelector<HTMLInputElement>('input')?.focus();
  }, []);

  const run = (work: Promise<{ tasks: Task[] }>) => {
    setWorking(true);
    setError(null);
    work.then((page) => onSaved(page.tasks), (err) => setError(errorText(err))).finally(() => setWorking(false));
  };

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const text = String(data.get('text') ?? '').trim();
    if (!text) return setError('Say what the task is.');
    if (time && !date) return setError('Pick a day for that time.');
    const at = date ? new Date(`${date}T${time || '00:00'}`) : null;
    if (at && Number.isNaN(at.getTime())) return setError('That date is not one I can read.');
    // The reminder comes at the due time, or at nine that morning for a day with no time.
    const remindAt = at && remind ? (time ? at : new Date(`${date}T09:00`)).toISOString() : null;
    const body: TaskPatch = { text, dueAt: at ? at.toISOString() : null, allDay: Boolean(at && !time), remindAt, repeat: String(data.get('repeat') ?? 'none') as TaskRepeat, private: data.get('private') === 'on' };
    run(task ? api.setTask(task.id, body) : api.addTask({ ...body, text }));
  };

  return (
    <dialog ref={box} className="modal" aria-labelledby="task-dialog-title" onClose={onClose} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={save}>
        <div className="panel-head">
          <strong id="task-dialog-title">{task ? 'Change task' : 'Add a task'}</strong>
          <button className="modal-x" type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <label>
          Task
          <input name="text" defaultValue={task?.text ?? ''} placeholder="Call the bank about the card" maxLength={500} autoComplete="off" autoFocus required />
        </label>
        <div className="modal-row">
          <label>
            Day
            <input name="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            <span>
              Time <span className="meta">optional</span>
            </span>
            <input name="time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <div className="modal-row">
          <label>
            Repeats
            <select name="repeat" defaultValue={task?.repeat ?? 'none'}>
              <option value="none">Does not repeat</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </select>
          </label>
        </div>
        <label className="inline">
          <input type="checkbox" checked={remind && Boolean(date)} disabled={!date} onChange={(e) => setRemind(e.target.checked)} />
          Remind me {date ? (time ? 'at that time' : 'at 9 that morning') : '(pick a day first)'}
        </label>
        <label className="inline">
          <input name="private" type="checkbox" defaultChecked={task?.sensitivity === 'private'} />
          Private: its words stay out of notifications and are not sent to the model unless I allow it
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          {task && (
            <button className="chip danger modal-left" type="button" disabled={working} onClick={() => run(api.setTask(task.id, { state: 'dropped' }))}>
              Drop it
            </button>
          )}
          <button className="chip" type="button" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button className="chip gold" type="submit" disabled={working}>
            {working ? 'Saving…' : task ? 'Save' : 'Add task'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
