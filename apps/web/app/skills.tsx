'use client';

import { readSkillsFile, skillFile, skillsFile, SKILLS_FILE_MAX, type Skill, type SkillEntry, type SkillsPage } from '@ai-assist/core';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

type Draft = { id: string | null; name: string; description: string; body: string };
const EMPTY: Draft = { id: null, name: '', description: '', body: '' };
/** A file the owner picked, read but not yet imported. */
type Incoming = { from: string; skills: SkillEntry[]; problems: string[]; replace: boolean };

/** Hands the browser a file to save. Nothing leaves the page. */
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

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
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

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
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setDone(null);
    if (file.size > SKILLS_FILE_MAX) return setError('That is too big to be a skills file.');
    const read = readSkillsFile(await file.text());
    if (read.skills.length === 0) return setError(read.problems.join(' '));
    setDraft(null);
    setIncoming({ from: file.name, ...read, replace: false });
  };
  const mine = new Set(page.skills.map((s) => s.name));
  const clashes = incoming ? incoming.skills.filter((s) => mine.has(s.name)).length : 0;
  const adding = incoming ? incoming.skills.length - clashes : 0;
  const changing = incoming ? adding + (incoming.replace ? clashes : 0) : 0;
  const noRoom = page.skills.length + adding > limits.count;
  const bring = () => {
    if (!incoming || changing === 0 || noRoom) return;
    setWorking(true);
    setError(null);
    api
      .importSkills(incoming.skills, incoming.replace)
      .then(
        ({ imported, ...p }) => {
          setPage(p);
          setIncoming(null);
          const part = (n: number, word: string) => (n ? [`${n} ${word}`] : []);
          setDone(`Imported: ${[...part(imported.added.length, 'added'), ...part(imported.replaced.length, 'replaced'), ...part(imported.skipped.length, 'left as they were')].join(', ')}.`);
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setWorking(false));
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
              <button className="chip" title="Save this skill as a SKILL.md file" onClick={() => download(`${s.name}.md`, skillFile(s), 'text/markdown')}>
                Export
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

      {!draft && !incoming && (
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
          <button className="chip" disabled={working} onClick={() => picker.current?.click()}>
            Import…
          </button>
          {page.skills.length > 0 && (
            <button className="chip" title="Save all your skills as one file" onClick={() => download('nefertiti-skills.json', skillsFile(page.skills), 'application/json')}>
              Export all
            </button>
          )}
          <input
            ref={picker}
            type="file"
            accept=".json,.md,.txt,application/json,text/markdown,text/plain"
            hidden
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      )}
      {done && !incoming && <p className="hint" role="status">{done}</p>}

      {incoming && (
        <div className="skill-form">
          <div>
            <span className="profile-title">Import from {incoming.from}</span>
            <p className="hint">
              Nothing is saved yet. A skill is instructions I will follow, so read what you import, above all if someone else wrote it. Once imported, Edit shows the full text.
            </p>
          </div>
          <ul className="skills">
            {incoming.skills.map((s) => {
              const clash = mine.has(s.name);
              return (
                <li key={s.name} className={clash && !incoming.replace ? 'off' : ''}>
                  <div>
                    <span className="name">/{s.name}</span> <span className="tag">{clash ? (incoming.replace ? 'replaces yours' : 'you have this · skipped') : 'new'}</span> {!s.enabled && <span className="tag">off</span>}
                    <div className="src">{s.description}</div>
                    <details>
                      <summary className="hint">Instructions</summary>
                      <pre className="skill-body">{s.body}</pre>
                    </details>
                  </div>
                </li>
              );
            })}
          </ul>
          {incoming.problems.map((p) => (
            <p key={p} className="hint count over">{p}</p>
          ))}
          {clashes > 0 && (
            <label className="hint">
              <input type="checkbox" checked={incoming.replace} onChange={(e) => setIncoming({ ...incoming, replace: e.target.checked })} /> Replace the {clashes === 1 ? 'one' : clashes} I already have with the version in this file
            </label>
          )}
          {noRoom && <p className="hint count over">This would add {adding} and you have room for {Math.max(0, limits.count - page.skills.length)} more. Remove some first.</p>}
          <div className="chips">
            <button className="chip gold" disabled={working || changing === 0 || noRoom} onClick={bring}>
              {working ? 'Importing…' : changing === 0 ? 'Nothing to import' : `Import ${changing} skill${changing === 1 ? '' : 's'}`}
            </button>
            <button className="chip" disabled={working} onClick={() => setIncoming(null)}>
              Cancel
            </button>
          </div>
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
