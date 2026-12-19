'use client';

import { MODEL_KINDS, type ModelChoices, type ModelKind, type ModelSettings, type TaskClass } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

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

/** "claude-opus-5-5" as "Opus 5.5". A name in another shape is shown as it is. */
export const modelName = (id: string) => {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  if (id.startsWith('ollama/')) return `${id.slice(7)} (local)`;
  return m ? `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace(/-/g, '.')}` : id;
};
const price = (n: number) => `$${n < 1 ? n.toFixed(2) : String(n)}`;

/** Me → Models: the usual model for each class of message, and the exceptions the owner made for a kind of work. */
export function Models({ active }: { active: boolean }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ kind: ModelKind; taskClass: TaskClass; model: string }>({ kind: 'code', taskClass: 'deep', model: '' });

  useEffect(() => {
    if (!active) return;
    api.models().then(setSettings, (err) => setError(errorText(err)));
  }, [active]);

  if (!settings) return error ? <p className="error" role="alert">{error}</p> : null;
  const { available, server, chosen } = settings;

  const save = (next: ModelChoices) => {
    setWorking(true);
    setError(null);
    api
      .setModels(next)
      .then(setSettings, (err) => setError(errorText(err)))
      .finally(() => setWorking(false));
  };
  const option = (m: { id: string; input: number; output: number; local?: boolean }) => `${modelName(m.id)} · ${m.local ? 'on your own server, no charge' : m.input || m.output ? `${price(m.input)} in, ${price(m.output)} out` : 'price not known'}`;

  /** The usual model for a class. Choosing the one the server already gives takes the choice away again. */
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

  // The exceptions in force, the owner's own first; one the server's settings make is listed but is not theirs to remove here.
  const rules = MODEL_KINDS.flatMap((kind) =>
    CLASSES.flatMap((c) => {
      const mine = chosen.kinds[kind]?.[c.id];
      const theirs = server.kinds[kind]?.[c.id];
      return mine ? [{ kind, c, model: mine.model, mine: true }] : theirs ? [{ kind, c, model: theirs.model, mine: false }] : [];
    }),
  );
  const anyChoice = Object.keys(chosen.classes).length > 0 || MODEL_KINDS.some((k) => Object.keys(chosen.kinds[k] ?? {}).length > 0);

  return (
    <div className="models">
      <div className="panel-head">
        <h2>Models</h2>
        {anyChoice && (
          <button className="btn ghost sm" disabled={working} onClick={() => save({ classes: {}, kinds: {} })}>
            Reset all
          </button>
        )}
      </div>
      <p className="hint">Each message is sorted into quick, general or think hard, and the model you pick here answers it. Prices are per million tokens, as the ledger under Activity counts them.</p>

      <div className="models-usual">
        {CLASSES.map((c) => (
          <label key={c.id} className="models-row">
            <span>{c.label}</span>
            <select value={chosen.classes[c.id]?.model ?? server.classes[c.id].model} disabled={working} onChange={(e) => setUsual(c.id, e.target.value)}>
              {available.map((m) => (
                <option key={m.id} value={m.id}>
                  {option(m)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <h3>Exceptions</h3>
      {rules.length === 0 && !adding && <p className="hint">None. Every kind of work uses the three models above.</p>}
      {rules.length > 0 && (
        <ul className="models-rules">
          {rules.map((r) => (
            <li key={`${r.kind}-${r.c.id}`}>
              <span>
                <b>{KIND_LABEL[r.kind]}</b>, {r.c.when}: {modelName(r.model)}
                {!r.mine && <em> · set on the server</em>}
              </span>
              {r.mine && (
                <button className="btn ghost sm" disabled={working} aria-label={`Remove the exception for ${KIND_LABEL[r.kind]}, ${r.c.when}`} onClick={() => setRule(r.kind, r.c.id, null)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <form
          className="models-add"
          onSubmit={(e) => {
            e.preventDefault();
            setRule(draft.kind, draft.taskClass, draft.model || available[0]!.id);
            setAdding(false);
          }}
        >
          <label>
            Kind of work
            <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as ModelKind })}>
              {MODEL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            When
            <select value={draft.taskClass} onChange={(e) => setDraft({ ...draft, taskClass: e.target.value as TaskClass })}>
              {CLASSES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Use
            <select value={draft.model || available[0]!.id} onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
              {available.map((m) => (
                <option key={m.id} value={m.id}>
                  {option(m)}
                </option>
              ))}
            </select>
          </label>
          <p className="hint">{KIND_LABEL[draft.kind]}: {KIND_HINT[draft.kind]}.</p>
          <div className="models-add-buttons">
            <button type="submit" className="btn sm" disabled={working}>
              Add exception
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button className="btn ghost sm models-new" disabled={working} onClick={() => setAdding(true)}>
          Add an exception
        </button>
      )}
      <p className="hint">Private things come first: a reply that carries them uses the model chosen for private things, whatever else is in the message.</p>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
