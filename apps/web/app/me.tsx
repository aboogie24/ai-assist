'use client';

import type { Fact, Health, Sensitivity, UsageSummary, User, Voice, VoiceStatus } from '@ai-assist/core';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from './api';
import { Backups } from './backups';
import { Connections } from './connections';
import { ImportExport } from './importing';
import { useEscape } from './escape';
import { Inferences } from './inferences';
import { ProactivePanel } from './proactive';
import { McpServers } from './mcp';
import { Profile } from './profile';
import { Models } from './models';
import { Skills } from './skills';
import { Tidy } from './tidy';
import { shortUrl, WebAccess } from './webaccess';

const money = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const SOURCE: Record<string, string> = { chat: 'From conversation', typed: 'Typed by you', file: 'Found in a file, accepted by you', source: 'Found in a connected source, accepted by you' };
const PURPOSE: Record<string, string> = { chat: 'Answer', classify: 'Choosing a model', extract: 'Checking what to remember', entities: 'Looking for people and projects', transcribe: 'Hearing you', speak: 'Speaking a reply', nudge: 'Looking over your day', tidy: 'Tidying memory', learn: 'Reading for things to remember', embed: 'Indexing for search by meaning' };
const VOICE_LABELS = ['gender', 'age', 'accent', 'descriptive', 'use_case'];

/** The page is split into sections, one shown at a time, so each stays short. */
const TABS = [
  { id: 'memory', label: 'Memory', group: 'You' },
  { id: 'activity', label: 'Activity', group: 'You' },
  { id: 'data', label: 'Backups & data', group: 'You' },
  { id: 'her', label: 'Persona', group: 'Nefertiti' },
  { id: 'voice', label: 'Voice', group: 'Nefertiti' },
  { id: 'proactive', label: 'On her own', group: 'Nefertiti' },
  { id: 'skills', label: 'Skills', group: 'Nefertiti' },
  { id: 'models', label: 'Models', group: 'Setup' },
  { id: 'connections', label: 'Connections', group: 'Setup' },
] as const;
const GROUPS = ['You', 'Nefertiti', 'Setup'] as const;
type Tab = (typeof TABS)[number]['id'];
const TAB_KEY = 'nef_me_tab';
/** How many ledger rows are shown before "Show all". */
const CALLS_SHOWN = 15;

/** Paces she can speak at. The speech provider accepts 0.7 to 1.2; beyond that the voice distorts. */
const SPEEDS: [number, string][] = [[0.9, 'Slower'], [1, 'Normal'], [1.1, 'A little faster'], [1.2, 'Fastest']];

export function Me({ user, version, active, onChanged }: { user: User; version: number; active: boolean; onChanged: () => void }) {
  const [facts, setFacts] = useState<Fact[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | Sensitivity>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<Fact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('memory');
  const [allCalls, setAllCalls] = useState(false);
  // People and topics whose private memories are used without asking. Each can be withdrawn here.
  const [allowed, setAllowed] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (active && tab === 'memory') api.allowedTopics().then(setAllowed).catch(() => setAllowed([]));
  }, [active, tab]);
  // Search by meaning: on only when an embeddings key is set.
  const [meaning, setMeaning] = useState<{ provider: string | null; model: string | null; embedded: number; pending: number } | null>(null);
  useEffect(() => {
    if (active && tab === 'memory') api.embeddings().then(setMeaning).catch(() => setMeaning(null));
  }, [active, tab, version]);
  async function stopAllowing(id: string) {
    try {
      await api.updateEntity(id, { alwaysAllow: false });
      setAllowed((all) => all.filter((t) => t.id !== id));
    } catch (err) {
      setError(errorText(err));
    }
  }

  // Come back to the section you were last on. Returning from Google's sign-in lands on Connections.
  useEffect(() => {
    if (/[?&]connect(ed|_error)=/.test(window.location.search)) return setTab('connections');
    const saved = window.sessionStorage.getItem(TAB_KEY);
    if (TABS.some((t) => t.id === saved)) setTab(saved as Tab);
  }, []);
  const choose = (next: Tab) => {
    setTab(next);
    window.sessionStorage.setItem(TAB_KEY, next);
  };

  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [voiceQuery, setVoiceQuery] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [sampling, setSampling] = useState<string | null>(null);
  const sample = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    try {
      const [f, u, h, v] = await Promise.all([api.facts(), api.usage(), api.health().catch(() => null), api.voice().catch(() => null)]);
      setFacts(f);
      setUsage(u);
      setHealth(h);
      setVoice(v);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, version, load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return facts.filter((f) => (filter === 'all' || f.sensitivity === filter) && (!needle || `${f.text} ${f.subject}`.toLowerCase().includes(needle)));
  }, [facts, query, filter]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      // Bumps the shared version: this page reloads, and the Stream picks the change up too.
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  };

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const text = String(data.get('text') ?? '').trim();
    if (!text) return;
    const subject = String(data.get('subject') ?? '').trim();
    void act(async () => {
      await api.addFact({ text, subject: subject || undefined, sensitivity: data.get('private') ? 'private' : undefined });
      form.reset();
    });
  }

  function save(e: FormEvent<HTMLFormElement>, fact: Fact) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('text') ?? '').trim();
    if (!text) return;
    void act(async () => {
      await api.updateFact(fact.id, { text });
      setOpenId(null);
    });
  }

  async function showVoices() {
    setVoiceError(null);
    try {
      setVoices(await api.voices());
    } catch (err) {
      setVoiceError(errorText(err));
    }
  }

  async function chooseSpeed(speed: number) {
    setVoiceError(null);
    try {
      setVoice(await api.setVoiceSpeed(speed));
    } catch (err) {
      setVoiceError(errorText(err));
    }
  }

  function playSample(v: Voice) {
    sample.current?.pause();
    if (sampling === v.id || !v.previewUrl) return setSampling(null);
    const el = new Audio(v.previewUrl);
    sample.current = el;
    setSampling(v.id);
    el.onended = el.onerror = () => sample.current === el && setSampling(null);
    void el.play().catch(() => sample.current === el && setSampling(null));
  }

  async function chooseVoice(id: string) {
    setVoiceError(null);
    try {
      setVoice(await api.setVoice(id));
    } catch (err) {
      setVoiceError(errorText(err));
    }
  }

  const voicesShown = useMemo(() => {
    const needle = voiceQuery.trim().toLowerCase();
    return (voices ?? []).filter((v) => !needle || `${v.name} ${v.description ?? ''} ${Object.values(v.labels).join(' ')}`.toLowerCase().includes(needle));
  }, [voices, voiceQuery]);
  const chosen = voices?.find((v) => v.id === voice?.voiceId);
  const closeVoices = () => {
    sample.current?.pause();
    setSampling(null);
    setVoices(null);
    setVoiceQuery('');
  };
  // Escape closes whichever list or editor is open in the section being shown.
  useEscape(active && tab === 'voice' && voices !== null, closeVoices);
  useEscape(active && tab === 'memory' && openId !== null, () => setOpenId(null));

  const privateCount = facts.filter((f) => f.sensitivity === 'private').length;
  const pct = usage && usage.budgetUsd > 0 ? Math.min(100, (usage.monthSpendUsd / usage.budgetUsd) * 100) : 0;

  return (
    <section className="me">
      <nav className="subtabs" aria-label="Sections of Me">
        {GROUPS.map((g) => (
          <div key={g} className="subtabs-group" role="group" aria-label={g}>
            <span className="subtabs-title" aria-hidden>
              {g}
            </span>
            {TABS.filter((t) => t.group === g).map((t) => (
              <button key={t.id} className={tab === t.id ? 'on' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => choose(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="me-body">
      <header className="me-head">
        <h1>{TABS.find((t) => t.id === tab)?.label ?? 'Me'}</h1>
        <p className="hint">Everything I know about you, {user.name}, and how I am set up.</p>
      </header>

      {usage && usage.provider === null && (
        <p className="banner">No model is connected yet. Add ANTHROPIC_API_KEY to .env and restart the server; until then I can keep memories you type here but cannot reply.</p>
      )}
      {usage?.provider === 'mock' && <p className="banner">Running on the mock model: replies are canned test text, not a real model.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {tab === 'memory' && (
        <>
      <div className="stats two">
        <div className="stat">
          <b>{facts.length}</b>
          {facts.length === 1 ? 'memory' : 'memories'}
        </div>
        <div className="stat">
          <b>{privateCount}</b>
          marked private
        </div>
      </div>
      {allowed.length > 0 && (
        <>
          <h2>Always allowed</h2>
          <p className="hint">Private memories and notes that name these are used whenever they are relevant, without asking you first. Press one to go back to being asked.</p>
          <div className="chips">
            {allowed.map((t) => (
              <button key={t.id} className="chip on" onClick={() => void stopAllowing(t.id)} title={`Stop always allowing ${t.name}`}>
                {t.name} ✕
              </button>
            ))}
          </div>
        </>
      )}

        </>
      )}

      {tab === 'voice' && (
        <>
      <h2>My voice</h2>
      {!voice?.provider ? (
        <p className="hint">Voice is not set up. Add ELEVENLABS_API_KEY to .env and restart the server; until then I am text only.</p>
      ) : (
        <>
          <p className="hint">
            {voice.voiceId ? `I speak as ${chosen?.name ?? 'the voice you chose'}.` : 'No voice chosen yet, so I cannot speak.'} These are licensed stock voices from {voice.provider}; listen and pick one. What you say aloud,
            and each reply I speak, is sent to {voice.provider}. Audio is not kept on this server.
          </p>
          {voice.provider === 'mock' && <p className="banner">Running on mock speech: a canned transcript and a test tone, not a real voice.</p>}
          {voiceError && <p className="error" role="alert">{voiceError}</p>}
          {!voices ? (
            <>
              <div className="chips">
                <button className="chip" onClick={() => void showVoices()}>
                  {voice.voiceId ? 'Change voice' : 'Choose a voice'}
                </button>
              </div>
              <h3>How fast I speak</h3>
              <div className="chips" role="group" aria-label="How fast I speak">
                {SPEEDS.map(([speed, label]) => (
                  <button key={speed} className={`chip${Math.abs(voice.speed - speed) < 0.01 ? ' on' : ''}`} aria-pressed={Math.abs(voice.speed - speed) < 0.01} onClick={() => void chooseSpeed(speed)}>
                    {label}
                  </button>
                ))}
              </div>
              <p className="hint">This changes the pace only. How natural I sound comes from the voice you pick and from the speech model, which is set on the server.</p>
            </>
          ) : (
            <>
              <div className="panel-head">
                <input className="search" value={voiceQuery} onChange={(e) => setVoiceQuery(e.target.value)} placeholder="Filter voices: female, american, warm…" aria-label="Filter voices" autoFocus />
                <button className="chip" onClick={closeVoices} title="Close the list (Esc)">
                  Done
                </button>
              </div>
              {voicesShown.length === 0 && <p className="hint pad">No voices match.</p>}
              <ul className="facts">
                {voicesShown.map((v) => (
                  <li key={v.id} className="fact voice">
                    <div>
                      {v.name} {v.id === voice.voiceId && <span className="tag normal">in use</span>}
                      <div className="src">
                        {VOICE_LABELS.map((k) => v.labels[k]).filter(Boolean).join(' · ')}
                        {v.description ? ` — ${v.description}` : ''}
                      </div>
                    </div>
                    <div className="chips">
                      {v.previewUrl && (
                        <button className="chip" onClick={() => playSample(v)}>
                          {sampling === v.id ? 'Stop' : 'Listen'}
                        </button>
                      )}
                      {v.id !== voice.voiceId && (
                        <button className="chip gold" onClick={() => void chooseVoice(v.id)}>
                          Use this voice
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

        </>
      )}

      {tab === 'connections' && (
        <>
          <Connections active={active} />
          <WebAccess active={active} />
          <McpServers active={active} />
        </>
      )}

      {tab === 'proactive' && <ProactivePanel active={active} />}

      {tab === 'her' && <Profile active={active} />}

      {tab === 'skills' && <Skills active={active} />}

      {tab === 'models' && <Models active={active} />}

      {tab === 'memory' && (
        <>
      <Tidy active={active} version={version} onChanged={onChanged} />
      <h2>What I know</h2>
      {meaning && (
        <p className="hint">
          {meaning.provider
            ? `Search by meaning is on (${meaning.provider}, ${meaning.model}): ${meaning.embedded.toLocaleString()} normal memories and items indexed${meaning.pending > 0 ? `, ${meaning.pending.toLocaleString()} waiting` : ''}. Private ones are never sent; I find those by keyword.`
            : 'Search by meaning is off, so I find things by keyword. Set OPENAI_API_KEY in .env to turn it on.'}
        </p>
      )}
      <input className="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memory: a person, a project, a word…" aria-label="Search memory" />
      <div className="chips">
        {(['all', 'normal', 'private'] as const).map((f) => (
          <button key={f} className={`chip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
            {f[0]!.toUpperCase() + f.slice(1)}
          </button>
        ))}
        <span className="hint">
          {shown.length} shown · select a memory to change it
        </span>
      </div>

      <form className="addrow" onSubmit={add}>
        <input name="text" placeholder="Tell me something to remember…" aria-label="New memory" maxLength={1000} />
        <input name="subject" placeholder="About (You)" aria-label="Who or what it is about" maxLength={80} className="narrow" />
        <label className="inline">
          <input type="checkbox" name="private" /> private
        </label>
        <button className="chip gold">Add</button>
      </form>

      {deleted && (
        <div className="undo">
          <span>Deleted “{deleted.text}”</span>
          <button
            className="chip"
            onClick={() =>
              void act(async () => {
                await api.restoreFact(deleted.id);
                setDeleted(null);
              })
            }
          >
            Undo
          </button>
        </div>
      )}

      {shown.length === 0 && <p className="hint pad">{facts.length === 0 ? 'Nothing yet. Tell me things in Talk, or add one above.' : 'Nothing matches.'}</p>}
      {shown.length > 0 && (
        <div className="facts-head" aria-hidden>
          <span>Memory</span>
          <span>About</span>
          <span>Source</span>
          <span>Added</span>
        </div>
      )}
      <ul className="facts">
        {shown.map((fact) => {
          const open = openId === fact.id;
          const other: Sensitivity = fact.sensitivity === 'private' ? 'normal' : 'private';
          return (
            <li key={fact.id} className={`fact${open ? ' open' : ''}`}>
              <button className="frow" onClick={() => setOpenId(open ? null : fact.id)} aria-expanded={open}>
                <span className="f-text">
                  {fact.text}
                  {fact.sensitivity === 'private' && <span className="tag private">private</span>}
                </span>
                <span className="f-about">{fact.subject}</span>
                <span className="f-src">{SOURCE[fact.source] ?? fact.source}</span>
                <span className="f-when">{when(fact.createdAt)}</span>
              </button>
              {open && (
                <form className="editor" onSubmit={(e) => save(e, fact)}>
                  <input name="text" defaultValue={fact.text} aria-label="Memory text" maxLength={1000} />
                  <div className="chips">
                    <button className="chip gold">Save</button>
                    <button type="button" className="chip" onClick={() => void act(() => api.updateFact(fact.id, { sensitivity: other }))}>
                      Make {other}
                    </button>
                    <button
                      type="button"
                      className="chip danger"
                      onClick={() =>
                        void act(async () => {
                          await api.deleteFact(fact.id);
                          setDeleted(fact);
                          setOpenId(null);
                        })
                      }
                    >
                      Delete
                    </button>
                    <button type="button" className="chip" onClick={() => setOpenId(null)} title="Close without saving (Esc)">
                      Close
                    </button>
                  </div>
                  {fact.history.map((h) => (
                    <div key={h.id} className="src">
                      ↳ {h.change} · {when(h.createdAt)}
                      {h.previousText ? ` · was: ${h.previousText}` : ''}
                    </div>
                  ))}
                </form>
              )}
            </li>
          );
        })}
      </ul>


      <Inferences active={active} version={version} />
        </>
      )}

      {tab === 'activity' && (
        <>
      <h2>What left your server</h2>
      <div className="stats one">
        <div className="stat">
          <b>{usage ? money(usage.monthSpendUsd) : '…'}</b>
          of {usage ? `$${usage.budgetUsd}` : '…'} this month
          <div className="meter">
            <i style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>
      <p className="hint">Every model and speech call, newest first: what it was for, which model, how many memories went with it, and anything searched for or read on the web.</p>
      {usage && usage.calls.length === 0 && <p className="hint pad">No model calls yet.</p>}
      <ul className="facts">
        {(allCalls ? usage?.calls : usage?.calls.slice(0, CALLS_SHOWN))?.map((c) => (
          <li key={c.id} className="fact">
            {PURPOSE[c.purpose] ?? c.purpose} → {c.model}
            {c.privateSent > 0 && <span className="tag private">{c.privateSent} private sent</span>}
            {c.webSearches + c.webFetches > 0 && <span className="tag">web</span>}
            {c.toolLog.length > 0 && <span className="tag">tools</span>}
            <div className="src">
              {when(c.createdAt)} · {c.inputTokens + c.outputTokens > 0 ? `${c.factsSent} ${c.factsSent === 1 ? 'memory' : 'memories'}${c.itemsSent > 0 ? ` · ${c.itemsSent} ${c.itemsSent === 1 ? 'note or card' : 'notes or cards'}` : ''} · ${c.inputTokens + c.outputTokens} tokens` : c.provider} · {money(c.costUsd)}
            </div>
            {c.toolLog.length > 0 && (
              <div className="src">
                {c.toolLog.map((t, i) => (
                  <span key={i}>
                    {i > 0 ? ' · ' : ''}
                    {t.ran ? 'called' : 'proposed'} {t.server} · {t.tool}
                  </span>
                ))}
              </div>
            )}
            {c.webLog.length > 0 && (
              <div className="src">
                {c.webLog.map((w, i) => (
                  <span key={i} title={w.text}>
                    {i > 0 ? ' · ' : ''}
                    {w.kind === 'search' ? `searched “${w.text}”` : `read ${shortUrl(w.text)}`}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>

      {usage && usage.calls.length > CALLS_SHOWN && (
        <div className="chips">
          <button className="chip" onClick={() => setAllCalls(!allCalls)}>
            {allCalls ? 'Show fewer' : `Show all ${usage.calls.length}`}
          </button>
        </div>
      )}
        </>
      )}

      {tab === 'data' && (
        <>
      <Backups active={active} />

      <h2>Yours to take</h2>
      <p className="hint">A copy of everything I hold about you, as one file you can read.</p>
      <div className="chips">
        <a className="chip" href={api.exportUrl()}>
          Export everything
        </a>
      </div>
      <ImportExport onImported={onChanged} />

      <h2>System</h2>
      <div className="src">
        Server {health ? (health.ok ? 'healthy' : 'unhealthy') : 'unknown'} · database {health?.db ? 'connected' : 'unknown'} · version {health?.version ?? '…'} · model{' '}
        {usage?.provider ?? 'not connected'}
      </div>
        </>
      )}
      </div>
    </section>
  );
}
