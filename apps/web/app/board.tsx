'use client';

import type { Board, BoardCard, BoardCardPatch, BoardList, BoardsPage, CheckItem } from '@ai-assist/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from './api';
import { TrelloCopy } from './trello-copy';

// The owner's own board: lists side by side, cards dragged between them, and one card open in a drawer at the side.

const pad = (n: number) => String(n).padStart(2, '0');
const dateField = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeField = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const BOARD_KEY = 'nef_board';

/** When a card is due, in a few words: "Today", "Fri", "Dec 4 9:00 AM". */
function dueText(c: BoardCard, now = new Date()): string {
  if (!c.dueAt) return '';
  const d = new Date(c.dueAt);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 && days < 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return c.allDay ? day : `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}
const isLate = (c: BoardCard, now = new Date()) => Boolean(c.dueAt) && (c.allDay ? startOfDay(new Date(c.dueAt!)) < startOfDay(now) : new Date(c.dueAt!).getTime() < now.getTime());

export function BoardLens({ active }: { active: boolean }) {
  const [page, setPage] = useState<BoardsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [awayAsked, setAway] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [trello, setTrello] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  // What is being dragged, and the list and place it is over.
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ list: string; at: number } | null>(null);

  useEffect(() => {
    if (!active) return;
    // Read again each time the lens is opened: she may have changed the board in a conversation meanwhile.
    api.boards().then(setPage, (err) => setError(errorText(err)));
    // Copying from Trello is offered only when Trello is connected.
    api.connectors().then((c) => setTrello(c.connectors.find((x) => x.kind === 'trello')?.id ?? null), () => setTrello(null));
  }, [active]);
  useEffect(() => {
    setBoardId((old) => old ?? window.localStorage.getItem(BOARD_KEY));
  }, []);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  const run = (work: Promise<BoardsPage>, then?: (page: BoardsPage) => void) => {
    setWorking(true);
    setError(null);
    return work
      .then(
        (next) => {
          setPage(next);
          then?.(next);
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setWorking(false));
  };
  const choose = (id: string) => {
    setBoardId(id);
    setOpenId(null);
    setAway(false);
    window.localStorage.setItem(BOARD_KEY, id);
  };

  if (!page) return <div className="board">{error ? <p className="error" role="alert">{error}</p> : <p className="hint pad">Reading your board…</p>}</div>;
  const board: Board | undefined = page.boards.find((b) => b.id === boardId) ?? page.boards[0];
  // With nothing left put away, the board is shown again.
  const away = awayAsked && Boolean(board?.archived.length);
  const open = board ? [...board.lists.flatMap((l) => l.cards), ...board.archived].find((c) => c.id === openId) ?? null : null;

  const full = page.boards.length >= page.limits.boards;
  const copier = copying && trello && (
    <TrelloCopy
      connectorId={trello}
      onClose={() => setCopying(false)}
      onCopied={() => void run(api.boards(), (next) => choose(next.boards[next.boards.length - 1]!.id))}
    />
  );
  const newBoard = () => {
    const name = window.prompt('Name the board', page.boards.length ? '' : 'My board')?.trim();
    if (name) void run(api.addBoard({ name }), (next) => choose(next.boards[next.boards.length - 1]!.id));
  };

  if (!board)
    return (
      <div className="board">
        <div className="board-empty">
          <h2>Your board</h2>
          <p className="hint">Lists of cards for work that moves through stages. It starts with To do, Doing and Done, and you can rename them. She can add and move cards when you ask.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="chip gold" disabled={working} onClick={newBoard}>
            Start a board
          </button>
          {trello && (
            <button className="chip" disabled={working} onClick={() => setCopying(true)}>
              Copy from Trello…
            </button>
          )}
        </div>
        {copier}
      </div>
    );

  const drop = (list: BoardList, at: number) => {
    const id = drag;
    setDrag(null);
    setOver(null);
    if (!id) return;
    const from = board.lists.find((l) => l.cards.some((c) => c.id === id));
    const was = from?.cards.findIndex((c) => c.id === id) ?? -1;
    // The place is counted without the card itself, so one dropped lower in its own list lands where it was let go.
    const position = from?.id === list.id && was < at ? at - 1 : at;
    if (from?.id === list.id && was === position) return;
    void run(api.setBoardCard(id, { listId: list.id, position }));
  };

  const listMenu = (l: BoardList, i: number) => (
    <div className="board-menu" role="menu">
      <button role="menuitem" onClick={() => { setMenu(null); const name = window.prompt('Rename the list', l.name)?.trim(); if (name && name !== l.name) void run(api.setBoardList(l.id, { name })); }}>
        Rename
      </button>
      <button role="menuitem" onClick={() => { setMenu(null); void run(api.setBoardList(l.id, { done: !l.done })); }}>
        {l.done ? 'Cards here are not finished' : 'Cards here are finished'}
      </button>
      {i > 0 && (
        <button role="menuitem" onClick={() => { setMenu(null); void run(api.setBoardList(l.id, { position: i - 1 })); }}>
          Move left
        </button>
      )}
      {i < board.lists.length - 1 && (
        <button role="menuitem" onClick={() => { setMenu(null); void run(api.setBoardList(l.id, { position: i + 1 })); }}>
          Move right
        </button>
      )}
      <button
        role="menuitem"
        className="danger"
        onClick={() => {
          setMenu(null);
          if (window.confirm(l.cards.length ? `Delete “${l.name}” and the ${l.cards.length} card${l.cards.length === 1 ? '' : 's'} on it? This cannot be undone.` : `Delete the list “${l.name}”?`)) void run(api.removeBoardList(l.id));
        }}
      >
        Delete list
      </button>
    </div>
  );

  return (
    <div className="board" onClick={() => menu && setMenu(null)}>
      <div className="board-tools">
        {page.boards.map((b) => (
          <button key={b.id} className={`chip${b.id === board.id ? ' lit' : ''}`} aria-pressed={b.id === board.id} onClick={() => choose(b.id)}>
            {b.name}
          </button>
        ))}
        {trello ? (
          <span className="board-anchor">
            <button className="chip" disabled={working || full} aria-haspopup="menu" aria-expanded={menu === 'new'} onClick={(e) => { e.stopPropagation(); setMenu(menu === 'new' ? null : 'new'); }}>
              + Board
            </button>
            {menu === 'new' && (
              <div className="board-menu" role="menu">
                <button role="menuitem" onClick={newBoard}>
                  New board
                </button>
                <button role="menuitem" onClick={() => setCopying(true)}>
                  Copy from Trello…
                </button>
              </div>
            )}
          </span>
        ) : (
          <button className="chip" disabled={working || full} onClick={newBoard}>
            + Board
          </button>
        )}
        <span className="board-right">
          {board.archived.length > 0 && (
            <button className={`chip${away ? ' lit' : ''}`} aria-pressed={away} onClick={() => setAway(!away)}>
              Put away · {board.archived.length}
            </button>
          )}
          <span className="board-anchor">
            <button className="chip" aria-haspopup="menu" aria-expanded={menu === 'board'} aria-label={`More for ${board.name}`} onClick={(e) => { e.stopPropagation(); setMenu(menu === 'board' ? null : 'board'); }}>
              ⋯
            </button>
            {menu === 'board' && (
              <div className="board-menu right" role="menu">
                <button role="menuitem" onClick={() => { const name = window.prompt('Rename the board', board.name)?.trim(); if (name && name !== board.name) void run(api.setBoard(board.id, { name })); }}>
                  Rename board
                </button>
                <button role="menuitem" disabled={board.lists.length >= page.limits.lists} onClick={() => { const name = window.prompt('Name the list')?.trim(); if (name) void run(api.addBoardList(board.id, { name })); }}>
                  Add a list
                </button>
                <button
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    const n = board.lists.reduce((sum, l) => sum + l.cards.length, 0) + board.archived.length;
                    if (window.confirm(`Delete the board “${board.name}”${n ? ` and its ${n} card${n === 1 ? '' : 's'}` : ''}? This cannot be undone.`)) void run(api.removeBoard(board.id), () => { setBoardId(null); setOpenId(null); });
                  }}
                >
                  Delete board
                </button>
              </div>
            )}
          </span>
        </span>
      </div>
      {error && <p className="error center" role="alert">{error}</p>}
      <div className="board-stage">
        <div className="board-lists">
          {away ? (
            <section className="board-list wide" aria-label="Cards put away">
              <h3>
                Put away <span>{board.archived.length}</span>
              </h3>
              <p className="hint">Off the board and out of her way. Bring one back, or open it to delete it for good.</p>
              {board.archived.map((c) => (
                <div key={c.id} className="board-card">
                  <button className="board-card-open" onClick={() => setOpenId(c.id)}>
                    <span>{c.title}</span>
                  </button>
                  <button className="chip" disabled={working} onClick={() => void run(api.setBoardCard(c.id, { archived: false }))}>
                    Bring back
                  </button>
                </div>
              ))}
            </section>
          ) : (
            <>
              {board.lists.map((l, i) => (
                <section
                  key={l.id}
                  className={`board-list${over?.list === l.id ? ' over' : ''}`}
                  aria-label={`${l.name}, ${l.cards.length} card${l.cards.length === 1 ? '' : 's'}`}
                  onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    if (over?.list !== l.id) setOver({ list: l.id, at: l.cards.length });
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    drop(l, over?.list === l.id ? over.at : l.cards.length);
                  }}
                >
                  <h3>
                    {l.name} <span>{l.cards.length}</span>
                    {l.done && <span className="tag ok">finished</span>}
                    <span className="board-anchor board-end">
                      <button className="board-dots" aria-haspopup="menu" aria-expanded={menu === l.id} aria-label={`More for the list ${l.name}`} onClick={(e) => { e.stopPropagation(); setMenu(menu === l.id ? null : l.id); }}>
                        ⋯
                      </button>
                      {menu === l.id && listMenu(l, i)}
                    </span>
                  </h3>
                  <div className="board-cards">
                  {l.cards.map((c, at) => (
                    <div
                      key={c.id}
                      className={`board-card${c.id === openId ? ' on' : ''}${c.id === drag ? ' lifted' : ''}${over?.list === l.id && over.at === at && drag ? ' before' : ''}`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', c.title);
                        setDrag(c.id);
                      }}
                      onDragEnd={() => { setDrag(null); setOver(null); }}
                      onDragOver={(e) => {
                        if (!drag) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const box = e.currentTarget.getBoundingClientRect();
                        const next = e.clientY < box.top + box.height / 2 ? at : at + 1;
                        if (over?.list !== l.id || over.at !== next) setOver({ list: l.id, at: next });
                      }}
                    >
                      <button className="board-card-open" onClick={() => setOpenId(c.id === openId ? null : c.id)} aria-expanded={c.id === openId}>
                        <span className={l.done ? 'struck' : undefined}>{c.title}</span>
                        <CardFacts card={c} finished={l.done} />
                      </button>
                    </div>
                  ))}
                  {over?.list === l.id && drag && over.at >= l.cards.length && <div className="board-slot" />}
                  <AddCard disabled={working} onAdd={(title) => run(api.addBoardCard({ listId: l.id, title }))} />
                  </div>
                </section>
              ))}
              {board.lists.length === 0 && <p className="hint pad">This board has no lists. Add one from the ⋯ menu.</p>}
            </>
          )}
        </div>
        {open && <CardDrawer key={open.id} card={open} board={board} working={working} run={run} onClose={() => setOpenId(null)} />}
      </div>
      {copier}
    </div>
  );
}

/** The small print under a card's title: its date, its steps, and whether it is private or hers. */
function CardFacts({ card, finished }: { card: BoardCard; finished: boolean }) {
  const done = card.checklist.filter((s) => s.done).length;
  const facts = [
    card.dueAt ? <span key="due" className={!finished && isLate(card) ? 'late' : undefined}>{dueText(card)}</span> : null,
    card.checklist.length ? <span key="steps">{done} of {card.checklist.length}</span> : null,
    card.notes ? <span key="notes">notes</span> : null,
    card.sensitivity === 'private' ? <span key="private">private</span> : null,
    card.source === 'chat' ? <span key="hers">added by Nefertiti</span> : null,
  ].filter(Boolean);
  return facts.length ? <span className="hint board-facts">{facts}</span> : null;
}

/** "+ Add a card" at the foot of a list: it turns into a box, and Enter adds the card and keeps the box for the next. */
function AddCard({ disabled, onAdd }: { disabled: boolean; onAdd: (title: string) => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  if (!adding)
    return (
      <button className="board-add" onClick={() => setAdding(true)}>
        + Add a card
      </button>
    );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text) return setAdding(false);
    void onAdd(text).then(() => setTitle(''));
  };
  return (
    <form className="board-adding" onSubmit={submit}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is the card?" maxLength={200} autoFocus aria-label="New card" onKeyDown={(e) => e.key === 'Escape' && setAdding(false)} onBlur={() => !title.trim() && setAdding(false)} />
      <button className="chip gold" type="submit" disabled={disabled}>
        Add
      </button>
    </form>
  );
}

/** One card, open at the side: its words and date are saved with Save; steps, moving and putting away happen at once. */
function CardDrawer({ card, board, working, run, onClose }: { card: BoardCard; board: Board; working: boolean; run: (work: Promise<BoardsPage>, then?: (page: BoardsPage) => void) => Promise<void>; onClose: () => void }) {
  const due = card.dueAt ? new Date(card.dueAt) : null;
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes);
  const [date, setDate] = useState(due ? dateField(due) : '');
  const [time, setTime] = useState(due && !card.allDay ? timeField(due) : '');
  const [secret, setSecret] = useState(card.sensitivity === 'private');
  const [step, setStep] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const head = useRef<HTMLInputElement>(null);
  useEffect(() => {
    head.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const set = (patch: BoardCardPatch) => run(api.setBoardCard(card.id, patch));
  const steps = (next: CheckItem[]) => set({ checklist: next });
  const wasDate = due ? dateField(due) : '';
  const wasTime = due && !card.allDay ? timeField(due) : '';
  const dirty = title.trim() !== card.title || notes !== card.notes || date !== wasDate || time !== wasTime || secret !== (card.sensitivity === 'private');
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setProblem('A card needs a title.');
    if (time && !date) return setProblem('Pick a day for that time.');
    const at = date ? new Date(`${date}T${time || '00:00'}`) : null;
    if (at && Number.isNaN(at.getTime())) return setProblem('That date is not one I can read.');
    setProblem(null);
    void set({ title: title.trim(), notes, dueAt: at ? at.toISOString() : null, allDay: Boolean(at && !time), private: secret });
  };
  const away = card.archivedAt !== null;

  return (
    <aside className="board-drawer" aria-label={`Card: ${card.title}`}>
      <form onSubmit={save}>
        <div className="panel-head">
          <span className="meta">{away ? 'Put away' : board.lists.find((l) => l.id === card.listId)?.name}{card.source === 'chat' ? ' · added by Nefertiti' : ''}</span>
          <button className="modal-x" type="button" aria-label="Close the card" onClick={onClose}>
            ×
          </button>
        </div>
        <label>
          Title
          <input ref={head} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoComplete="off" />
        </label>
        <label>
          Notes
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} maxLength={4000} />
        </label>
        <div className="modal-row">
          <label>
            Due
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            <span>
              Time <span className="meta">optional</span>
            </span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <label className="inline">
          <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />
          Private: she does not see it unless I allow private things for a message
        </label>
        {problem && <p className="error" role="alert">{problem}</p>}
        <div className="modal-actions">
          <button className="chip gold" type="submit" disabled={working || !dirty}>
            {dirty ? 'Save' : 'Saved'}
          </button>
        </div>
      </form>

      <h3>
        Steps {card.checklist.length > 0 && <span>{card.checklist.filter((s) => s.done).length} of {card.checklist.length}</span>}
      </h3>
      <ul className="board-steps">
        {card.checklist.map((s, i) => (
          <li key={`${i}-${s.text}`}>
            <label className="inline">
              <input type="checkbox" checked={s.done} disabled={working} onChange={() => void steps(card.checklist.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} />
              <span className={s.done ? 'struck' : undefined}>{s.text}</span>
            </label>
            <button className="modal-x" type="button" aria-label={`Remove the step ${s.text}`} disabled={working} onClick={() => void steps(card.checklist.filter((_, j) => j !== i))}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <form
        className="board-adding"
        onSubmit={(e) => {
          e.preventDefault();
          const text = step.trim();
          if (text) void steps([...card.checklist, { text, done: false }]).then(() => setStep(''));
        }}
      >
        <input value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a step" maxLength={200} aria-label="New step" />
        <button className="chip" type="submit" disabled={working || !step.trim()}>
          Add
        </button>
      </form>

      <h3>Where it is</h3>
      <div className="chips">
        {away ? (
          <button className="chip" disabled={working} onClick={() => void set({ archived: false })}>
            Bring back
          </button>
        ) : (
          <>
            <label className="inline">
              Move to
              <select value={card.listId} disabled={working} onChange={(e) => void set({ listId: e.target.value })}>
                {board.lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <button className="chip" disabled={working} onClick={() => void set({ archived: true }).then(onClose)}>
              Put away
            </button>
          </>
        )}
        <button
          className="chip danger"
          disabled={working}
          onClick={() => {
            if (window.confirm(`Delete “${card.title}” for good? This cannot be undone.`)) void run(api.removeBoardCard(card.id)).then(onClose);
          }}
        >
          Delete
        </button>
      </div>
    </aside>
  );
}
