'use client';

import type { Skill, SkillsPage } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

type Draft = { id: string | null; name: string; description: string; body: string };
const EMPTY: Draft = { id: null, name: '', description: '', body: '' };

/** Starting points, shown only as buttons that fill the form. Nothing is added until the owner saves. */
const EXAMPLES: Omit<Draft, 'id'>[] = [
  {
    name: 'plan-trip',
    description: 'When I ask you to plan or price a trip, or to compare flights or hotels.',
    body: [
      'Before searching, check that you have the dates, the departure airport and how many people are travelling. If one is missing, assume the most likely value, say what you assumed, and go on.',
      '',
      'Search flights first, then hotels. Show at most five options of each in a table: price, times, stops and duration for flights; price for the whole stay, area and cancellation terms for hotels.',
      '',
      'Under the tables, list what you could not confirm (baggage, fees) and anything on my calendar that clashes with the dates.',
      '',
      'End with the one option you would pick and why. Never say anything is booked: you can only search.',
    ].join('\n'),
  },
  {
    name: 'weekly-review',
    description: 'When I ask for my weekly review, or when you write the scheduled one.',
    body: [
      'Use four short sections in this order: Wins, Open loops, Deadlines in the next 14 days, Proposed plan for the week.',
      '',
      'Wins: at most three, each one line. Open loops: anything I said I would do that has no date or has gone quiet; for each, ask whether to schedule it, hand it off or drop it.',
      '',
      'Deadlines: a table with the date, what is due and the next action.',
      '',
      'Plan: one priority per day at most. If the week is overcommitted, say so first and say what you would cut.',
    ].join('\n'),
  },
  {
    name: 'decide',
    description: 'When I am weighing a decision and ask what I should do.',
    body: [
      'Start with your recommendation in one sentence.',
      '',
      'Then give two or three real options in a table: what it costs me, what it gets me, and what could go wrong.',
      '',
      'Name the one fact that would change your recommendation, and how I could find it out.',
      '',
      'If the decision works against something I have told you matters to me, say so once, plainly.',
    ].join('\n'),
  },
];

/** Me → Skills: instructions for one kind of request each. She sees the name and "when to use" line always, and loads the rest when a message needs it. */
export function Skills({ active }: { active: boolean }) {
  const [page, setPage] = useState<SkillsPage | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!active) return;
    api.skills().then(setPage, (err) => setError(errorText(err)));
  }, [active]);

  if (!page) return error ? <p className="error" role="alert">{error}</p> : null;
  const { limits } = page;

  const run = (work: Promise<SkillsPage>, then?: () => void) => {
    setWorking(true);
    setError(null);
    work
      .then(
        (p) => {
          setPage(p);
          then?.();
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setWorking(false));
  };

  const name = draft?.name.trim().toLowerCase() ?? '';
  const nameOk = /^[a-z0-9][a-z0-9-]{0,39}$/.test(name);
  const ready = draft && nameOk && draft.description.trim() && draft.body.trim() && draft.description.length <= limits.description && draft.body.length <= limits.body;
  const full = page.skills.length >= limits.count;
  const unused = EXAMPLES.filter((e) => !page.skills.some((s) => s.name === e.name));

  const save = () => {
    if (!draft || !ready) return;
    const input = { name, description: draft.description, body: draft.body };
    run(draft.id ? api.updateSkill(draft.id, input) : api.addSkill({ ...input, enabled: true }), () => setDraft(null));
  };
  const edit = (s: Skill) => setDraft({ id: s.id, name: s.name, description: s.description, body: s.body });

  return (
    <div className="profile">
      <h2>Skills</h2>
      <p className="hint">
        A skill is a set of instructions for one kind of request, written in your own words. With every message I see only each skill’s name and its “when to use” line; I load the full instructions when a message fits, and a step under my reply says
        when I did. To use one outright, start a message with a slash and its name, like <code>/plan-trip</code>. Skills are sent to the model like anything else you write to me, and they cannot loosen my rules about privacy or about confirming
        before I change anything.
      </p>

      {page.skills.length === 0 && !draft && <p className="hint pad">No skills yet. Start from an example below, or write your own.</p>}
      <ul className="skills">
        {page.skills.map((s) => (
          <li key={s.id} className={s.enabled ? '' : 'off'}>
            <div>
              <span className="name">/{s.name}</span> {!s.enabled && <span className="tag">off</span>}
              <div className="src">{s.description}</div>
            </div>
            <div className="chips tight">
              <button className={`chip${s.enabled ? ' on' : ''}`} aria-pressed={s.enabled} disabled={working} onClick={() => run(api.updateSkill(s.id, { enabled: !s.enabled }))}>
                {s.enabled ? 'On' : 'Off'}
              </button>
              <button className="chip" disabled={working} onClick={() => edit(s)}>
                Edit
              </button>
              <button
                className="chip danger"
                disabled={working}
                onClick={() => {
                  if (window.confirm(`Remove the skill “${s.name}”? This cannot be undone.`)) run(api.deleteSkill(s.id), () => setDraft((d) => (d?.id === s.id ? null : d)));
                }}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>

      {!draft && (
        <div className="chips">
          <button className="chip gold" disabled={full} onClick={() => setDraft(EMPTY)}>
            New skill
          </button>
          {!full && unused.map((e) => (
            <button key={e.name} className="chip" onClick={() => setDraft({ id: null, ...e })}>
              Start from “{e.name}”
            </button>
          ))}
          {full && <span className="hint">You have {limits.count} skills, the most I keep. Remove one to add another.</span>}
        </div>
      )}

      {draft && (
        <div className="skill-form">
          <label className="profile-field">
            <span className="profile-title">Name</span>
            <span className="hint">Lower-case letters, digits and dashes. It is also the slash command.</span>
            <input value={draft.name} placeholder="plan-trip" maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            {draft.name && !nameOk && <span className="hint count over">Use only lower-case letters, digits and dashes, starting with a letter or digit.</span>}
          </label>
          <label className="profile-field">
            <span className="profile-title">When to use it</span>
            <span className="hint">One or two lines. This is all I see until I load the skill, so say plainly what kind of request it is for.</span>
            <textarea rows={2} value={draft.description} placeholder="When I ask you to plan or price a trip." onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <span className={`hint count${draft.description.length > limits.description ? ' over' : ''}`}>
              {draft.description.length} / {limits.description}
            </span>
          </label>
          <label className="profile-field">
            <span className="profile-title">Instructions</span>
            <span className="hint">How to do it well: the steps, what to check first, how to lay out the answer, and why each matters to you.</span>
            <textarea rows={10} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            <span className={`hint count${draft.body.length > limits.body ? ' over' : ''}`}>
              {draft.body.length} / {limits.body}
            </span>
          </label>
          <div className="chips">
            <button className="chip gold" disabled={!ready || working} onClick={save}>
              {working ? 'Saving…' : draft.id ? 'Save changes' : 'Add skill'}
            </button>
            <button className="chip" disabled={working} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
