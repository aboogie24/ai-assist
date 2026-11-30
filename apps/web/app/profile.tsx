'use client';

import type { OwnerProfile } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

type Key = 'mission' | 'about' | 'style';
const FIELDS: { key: Key; title: string; hint: string; placeholder: string }[] = [
  {
    key: 'mission',
    title: 'My mission',
    hint: 'What I am for. What you are trying to achieve, and what you want from me in getting there.',
    placeholder: 'For example: help me run my week so the important work gets done before the urgent work, and make sure nothing I promise anyone goes quiet.',
  },
  {
    key: 'about',
    title: 'About you',
    hint: 'Who you are and what matters right now: your work, the people around you, what you are focused on this season.',
    placeholder: 'For example: what you do, who you look after, the two or three things that matter most over the next few months.',
  },
  {
    key: 'style',
    title: 'How to work with you',
    hint: 'How you like to be spoken to, when to push back, and anything I should never do.',
    placeholder: 'For example: be blunt, skip the preamble, challenge me when I take on too much, and never bring up work after 8pm.',
  },
];

/** Me → Nefertiti: the owner writes, in their own words, what she is for, who they are, and how to work with them. */
export function Profile({ active }: { active: boolean }) {
  const [saved, setSaved] = useState<OwnerProfile | null>(null);
  const [draft, setDraft] = useState<Record<Key, string>>({ mission: '', about: '', style: '' });
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!active) return;
    api.profile().then(
      (p) => {
        setSaved(p);
        setDraft({ mission: p.mission, about: p.about, style: p.style });
      },
      (err) => setError(errorText(err)),
    );
  }, [active]);

  if (!saved) return error ? <p className="error" role="alert">{error}</p> : null;
  const changed = FIELDS.some((f) => draft[f.key].trim() !== saved[f.key]);
  const tooLong = FIELDS.some((f) => draft[f.key].length > saved.limit);

  const save = () => {
    setWorking(true);
    setError(null);
    api
      .setProfile(draft)
      .then(
        (p) => {
          setSaved(p);
          setDraft({ mission: p.mission, about: p.about, style: p.style });
          setDone(true);
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setWorking(false));
  };

  return (
    <div className="profile">
      <h2>Who I am to you</h2>
      <p className="hint">
        Write these in your own words and I will carry them into every conversation and into what I raise on my own. They are sent to the model with every message, private or not, so keep anything you want held back as a private memory instead. My
        rules about privacy and about confirming before I change anything stay the same whatever you write here.
      </p>
      {FIELDS.map((f) => (
        <label key={f.key} className="profile-field">
          <span className="profile-title">{f.title}</span>
          <span className="hint">{f.hint}</span>
          <textarea
            rows={5}
            value={draft[f.key]}
            placeholder={f.placeholder}
            onChange={(e) => {
              setDone(false);
              setDraft({ ...draft, [f.key]: e.target.value });
            }}
          />
          <span className={`hint count${draft[f.key].length > saved.limit ? ' over' : ''}`}>
            {draft[f.key].length} / {saved.limit}
          </span>
        </label>
      ))}
      <div className="chips">
        <button className="chip gold" disabled={!changed || tooLong || working} onClick={save}>
          {working ? 'Saving…' : 'Save'}
        </button>
        {done && !changed && <span className="hint">Saved. I will use it from your next message.</span>}
        {tooLong && <span className="hint">One of these is too long.</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
