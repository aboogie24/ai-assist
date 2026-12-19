'use client';

import type { ConnectorInfo, ConnectorsPage, ItemInfo, Sensitivity, TrelloBoardChoice } from '@ai-assist/core';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { TrelloCopy } from './trello-copy';
import { api, errorText } from './api';
import { useEscape } from './escape';

const CONNECTED: Record<string, string> = { gcal: 'Google Calendar is connected.', gmail: 'Gmail is connected.' };
const CONNECT_ERROR: Record<string, string> = {
  declined: 'You declined access on Google’s screen, so nothing was connected.',
  expired: 'That sign-in took too long or was started somewhere else. Try again.',
  signed_out: 'You were signed out here when Google sent you back. Sign in and try again.',
  failed: 'Google sign-in did not complete. Check the client ID, secret and redirect address, then try again.',
};
const WRITE: Record<Exclude<ConnectorInfo['kind'], 'obsidian'>, { on: string; ask: string }> = {
  gcal: { on: 'can add and change events', ask: 'Let her add and change events' },
  gmail: { on: 'can draft and send', ask: 'Let her draft, send and file mail' },
  trello: { on: 'can add and change cards', ask: 'Let her add and change cards' },
};
const NOUN: Record<ConnectorInfo['kind'], [string, string]> = { obsidian: ['note', 'notes'], trello: ['card', 'cards'], gcal: ['event', 'events'], gmail: ['message', 'messages'] };
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Me → Connections: the sources she can read, what she has from them, and how each is tagged. */
export function Connections({ active }: { active: boolean }) {
  const [page, setPage] = useState<ConnectorsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [boards, setBoards] = useState<TrelloBoardChoice[] | null>(null);
  const [addingTrello, setAddingTrello] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ItemInfo[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [googleHelp, setGoogleHelp] = useState(false);
  /** The connection whose settings are open. Each row shows only its name and state until then. */
  const [managing, setManaging] = useState<string | null>(null);
  const [copyFrom, setCopyFrom] = useState<string | null>(null);

  const closeResults = () => {
    setItems(null);
    setQuery('');
  };
  // Escape closes the innermost thing that is open, one press at a time.
  const closeOne = () => {
    if (boards) return setBoards(null);
    if (confirmRemove) return setConfirmRemove(null);
    if (managing) return setManaging(null);
    if (addingTrello) return setAddingTrello(false);
    if (googleHelp) return setGoogleHelp(false);
    if (items) return closeResults();
  };
  useEscape(active && Boolean(boards || confirmRemove || managing || addingTrello || googleHelp || items), closeOne);

  // Coming back from Google's sign-in screen: say how it went, then tidy the address bar.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const ok = query.get('connected');
    const bad = query.get('connect_error');
    if (!ok && !bad) return;
    if (ok) setNotice(CONNECTED[ok] ?? 'Connected.');
    else setError(CONNECT_ERROR[bad!] ?? CONNECT_ERROR.failed!);
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function startGoogle(kind: 'gcal' | 'gmail', write = false) {
    setWorking(kind);
    setError(null);
    try {
      const { url } = await api.startGoogle(kind, write);
      window.location.assign(url);
    } catch (err) {
      setError(errorText(err));
      setWorking(null);
    }
  }

  const load = useCallback(async () => {
    try {
      setPage(await api.connectors());
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  /** Runs one change, shows it as in progress, then reloads the list. */
  async function act(label: string, fn: () => Promise<unknown>) {
    setWorking(label);
    setError(null);
    try {
      await fn();
      await load();
      setItems(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(null);
    }
  }

  function addTrello(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const key = String(data.get('key') ?? '').trim();
    const token = String(data.get('token') ?? '').trim();
    if (!key || !token) return;
    void act('trello', async () => {
      const made = await api.addConnector({ kind: 'trello', key, token });
      setAddingTrello(false);
      setBoards(await api.trelloBoards(made.id));
      // Open the new connection so the board list it needs next is on screen.
      setManaging(made.id);
    });
  }

  async function showBoards(c: ConnectorInfo) {
    setError(null);
    try {
      setBoards(await api.trelloBoards(c.id));
    } catch (err) {
      setError(errorText(err));
    }
  }

  function saveBoards(c: ConnectorInfo) {
    if (!boards) return;
    void act(c.id, async () => {
      await api.updateConnector(c.id, { boardIds: boards.filter((b) => b.selected).map((b) => b.id) });
      setBoards(null);
    });
  }

  async function search(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    try {
      setItems(await api.items(query.trim() || undefined));
    } catch (err) {
      setError(errorText(err));
    }
  }

  const has = (kind: ConnectorInfo['kind']) => page?.connectors.some((c) => c.kind === kind);
  const total = page?.connectors.reduce((n, c) => n + c.itemCount, 0) ?? 0;

  return (
    <>
      <h2>Connections</h2>
      <p className="hint">
        Sources I read, re-read every 15 minutes and keep on your server. Only the few notes or cards that match what you ask go to the model; private ones wait for your approval. I change nothing in them unless you allow it under Manage, and then
        only when you confirm each time.
      </p>
      {notice && <p className="banner ok">{notice}</p>}
      {copyFrom && <TrelloCopy connectorId={copyFrom} onClose={() => setCopyFrom(null)} />}
      {page?.trelloEnv.problem && <p className="error" role="alert">Trello in .env: {page.trelloEnv.problem}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <ul className="facts">
        {page?.connectors.map((c) => {
          const other: Sensitivity = c.defaultSensitivity === 'private' ? 'normal' : 'private';
          const busy = working === c.id;
          return (
            <li key={c.id} className="fact">
              <div className="conn-head">
                <span>
                  {c.name} <span className={`tag ${c.defaultSensitivity}`}>{c.defaultSensitivity} by default</span>
                  {c.kind !== 'obsidian' && <span className={`tag${c.canWrite ? ' ok' : ''}`}>{c.canWrite ? WRITE[c.kind].on + (c.kind === 'gmail' && c.canFile ? ' and file' : '') : 'read-only'}</span>}
                </span>
                <button
                  className={`chip${managing === c.id ? ' on' : ''}`}
                  aria-expanded={managing === c.id}
                  onClick={() => {
                    setManaging(managing === c.id ? null : c.id);
                    setConfirmRemove(null);
                    setBoards(null);
                  }}
                >
                  {managing === c.id ? 'Close' : 'Manage'}
                </button>
              </div>
              <div className="src">
                {c.itemCount} {NOUN[c.kind][c.itemCount === 1 ? 0 : 1]} · {c.privateCount} private ·{' '}
                {c.lastSyncAt ? `read ${when(c.lastSyncAt)}` : 'not read yet'}
                {c.kind === 'trello' && ` · ${c.boards.length ? c.boards.map((b) => b.name).join(', ') : 'no boards chosen yet'}`}
              </div>
              {c.lastError && <p className="error">{c.lastError}</p>}
              {managing === c.id && (
              <div className="manage">
                <div className="chips">
                  <button className="chip" disabled={busy} onClick={() => void act(c.id, () => api.syncConnector(c.id))}>
                    {busy ? 'Reading…' : 'Read again now'}
                  </button>
                  {c.kind === 'trello' && (
                    <button className="chip" disabled={busy} onClick={() => void showBoards(c)}>
                      Choose boards
                    </button>
                  )}
                  {c.kind === 'trello' && (
                    <button className="chip" disabled={busy} title="Makes a board of your own from each Trello board you pick. Trello is not changed." onClick={() => setCopyFrom(c.id)}>
                      Copy boards into my board
                    </button>
                  )}
                  <button className="chip" disabled={busy} onClick={() => void act(c.id, () => api.updateConnector(c.id, { defaultSensitivity: other }))}>
                    Make {other} by default
                  </button>
                  <button
                    className={`chip ${c.learns ? 'on' : ''}`}
                    disabled={busy}
                    aria-pressed={c.learns}
                    title={`${c.learns ? 'On. ' : ''}Each night, up to 12 new or changed items from here are sent to the model to look for things worth remembering${c.defaultSensitivity === 'private' ? ', private ones included' : ''}. Nothing is remembered until you accept it under Me → Memory.`}
                    onClick={() => void act(c.id, () => api.updateConnector(c.id, { learn: !c.learns }))}
                  >
                    {c.learns ? 'Learning from this · stop' : 'Learn from this'}
                  </button>
                  {c.kind === 'gmail' && c.canWrite && !c.canFile && (
                    <button className="chip gold" disabled={busy} title="Takes you to Google to grant one more permission: marking mail read, starring, archiving and moving to Trash. She still acts only when you confirm, and cannot delete mail for good." onClick={() => void startGoogle('gmail', true)}>
                      Let her file mail
                    </button>
                  )}
                  {c.kind !== 'obsidian' &&
                    (c.canWrite ? (
                      <button className="chip" disabled={busy} onClick={() => void act(c.id, () => api.updateConnector(c.id, { write: false }))}>
                        Make read-only
                      </button>
                    ) : c.kind === 'trello' ? (
                      <button className="chip" disabled={busy} title="She proposes a card and adds it only when you confirm. Your Trello token must allow writing." onClick={() => void act(c.id, () => api.updateConnector(c.id, { write: true }))}>
                        {WRITE.trello.ask}
                      </button>
                    ) : (
                      <button className="chip" disabled={busy} title="Takes you to Google to grant the extra permission. She still acts only when you confirm." onClick={() => void startGoogle(c.kind as 'gcal' | 'gmail', true)}>
                        {WRITE[c.kind].ask}
                      </button>
                    ))}
                  {confirmRemove === c.id ? (
                    <button
                      className="chip danger"
                      disabled={busy}
                      onClick={() =>
                        void act(c.id, async () => {
                          await api.removeConnector(c.id);
                          setConfirmRemove(null);
                          setBoards(null);
                        })
                      }
                    >
                      Remove it and its {c.itemCount} {c.itemCount === 1 ? 'item' : 'items'}
                    </button>
                  ) : (
                    <button className="chip danger" disabled={busy} onClick={() => setConfirmRemove(c.id)}>
                      Disconnect
                    </button>
                  )}
                  {confirmRemove === c.id && (
                    <button className="chip" disabled={busy} onClick={() => setConfirmRemove(null)}>
                      Keep it
                    </button>
                  )}
                </div>
              {c.kind === 'trello' && boards && (
                <div className="boards">
                  {boards.length === 0 && <p className="hint">This Trello account has no open boards.</p>}
                  {boards.map((b) => (
                    <label key={b.id} className="inline">
                      <input type="checkbox" checked={b.selected} onChange={(e) => setBoards(boards.map((x) => (x.id === b.id ? { ...x, selected: e.target.checked } : x)))} /> {b.name}
                    </label>
                  ))}
                  <div className="chips">
                    <button className="chip gold" disabled={busy} onClick={() => saveBoards(c)}>
                      {busy ? 'Reading…' : 'Read these boards'}
                    </button>
                    <button className="chip" onClick={() => setBoards(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              </div>
              )}
            </li>
          );
        })}
      </ul>

      {page && !has('obsidian') && (
        <div className="conn-add">
          <b>Obsidian vault</b>
          {page.vaultAvailable ? (
            <>
              <span className="hint">A vault folder is mounted. Notes start out private; you can change that after connecting.</span>
              <button className="chip gold" disabled={working === 'obsidian'} onClick={() => void act('obsidian', () => api.addConnector({ kind: 'obsidian' }))}>
                {working === 'obsidian' ? 'Reading…' : 'Connect'}
              </button>
            </>
          ) : (
            <span className="hint">
              No vault is mounted. Set <code>OBSIDIAN_VAULT</code> in <code>.env</code> to the full path of your vault folder and restart the server.
            </span>
          )}
        </div>
      )}

      {page && !has('trello') && (
        <div className="conn-add">
          <b>Trello</b>
          {!addingTrello ? (
            <>
              <span className="hint">Read-only, with an API key and token you create in Trello (not an Atlassian account token).</span>
              <button className="chip gold" onClick={() => setAddingTrello(true)}>
                Connect
              </button>
            </>
          ) : (
            <form className="conn-form" onSubmit={addTrello}>
              <ol className="hint">
                <li>
                  At <code>trello.com/apps/admin</code>, create a Power-Up (any name), open it, go to the “Trello Auth” tab and choose “Generate a new API Key”. You sign in with your Atlassian account, but the key comes from here, not from your Atlassian account settings.
                </li>
                <li>
                  Open <code>https://trello.com/1/authorize?expiration=never&amp;scope=read&amp;response_type=token&amp;key=YOUR_KEY</code> with your key in place of YOUR_KEY, and allow it. <code>scope=read</code> makes the token read-only. To let her add cards later, use <code>scope=read,write</code> instead; a read-only token will be refused when she tries.
                </li>
                <li>Paste both here. The token is stored encrypted on your server and sent only to Trello. Or put them in <code>.env</code> as <code>TRELLO_API_KEY</code> and <code>TRELLO_TOKEN</code> and restart; Trello then connects by itself.</li>
              </ol>
              <input name="key" placeholder="API key" aria-label="Trello API key" autoComplete="off" spellCheck={false} />
              <input name="token" type="password" placeholder="Token" aria-label="Trello token" autoComplete="off" />
              <div className="chips">
                <button className="chip gold" disabled={working === 'trello'}>
                  {working === 'trello' ? 'Checking…' : 'Check and connect'}
                </button>
                <button type="button" className="chip" onClick={() => setAddingTrello(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}
      {page &&
        (['gcal', 'gmail'] as const)
          .filter((kind) => !has(kind))
          .map((kind) => (
            <div className="conn-add" key={kind}>
              <b>{kind === 'gcal' ? 'Google Calendar' : 'Gmail'}</b>
              {page.google.configured ? (
                <>
                  <span className="hint">
                    {kind === 'gcal'
                      ? 'Read-only. Events from yesterday to 30 days ahead, on the calendars ticked in Google Calendar.'
                      : 'Read-only. The last 14 days of mail, without Promotions and Social. Mail starts out private.'}
                  </span>
                  <button className="chip gold" disabled={working === kind} onClick={() => void startGoogle(kind)}>
                    {working === kind ? 'Opening Google…' : 'Connect with Google'}
                  </button>
                </>
              ) : (
                <>
                  <span className="hint">Needs a Google OAuth client on this server first.</span>
                  <button className="chip" onClick={() => setGoogleHelp(!googleHelp)}>
                    {googleHelp ? 'Hide steps' : 'How to set it up'}
                  </button>
                </>
              )}
            </div>
          ))}
      {page && !page.google.configured && googleHelp && (
        <ol className="hint steps">
          <li>
            In the Google Cloud console, create a project, then enable the <b>Google Calendar API</b> and the <b>Gmail API</b> for it.
          </li>
          <li>
            Under Google Auth Platform → Audience, choose the <b>Personal</b> user type if it is offered: only your own account can sign in, with no warning screen and no expiry. (With External in “Testing”, access expires every 7 days.)
          </li>
          <li>
            Under Clients, create an OAuth client of type <b>Web application</b> and add this authorized redirect URI exactly: <code>{page.google.redirectUri}</code>
          </li>
          <li>
            Put the client ID and secret in <code>.env</code> as <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>, then restart the server.
          </li>
          <li>Come back here in a browser on this machine (Google only redirects to localhost or HTTPS) and press Connect.</li>
        </ol>
      )}
      <p className="hint">Apple Reminders is not built yet.</p>

      {total > 0 && (
        <>
          <form className="addrow" onSubmit={search}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Check what I have: a word from a note, card, event or email…" aria-label="Search connected items" />
            <button className="chip">{query.trim() ? 'Search' : 'Show newest'}</button>
          </form>
          {items && (
            <div className="panel-head">
              <span className="hint">{items.length === 0 ? 'Nothing matches.' : `${items.length} ${items.length === 1 ? 'item' : 'items'}${query.trim() ? ` matching “${query.trim()}”` : ', newest first'}`}</span>
              <button type="button" className="chip" onClick={closeResults} title="Close the results (Esc)">
                Close results
              </button>
            </div>
          )}
          {items && items.length > 0 && (
            <ul className="facts">
              {items.map((it) => (
                <li key={it.id} className="fact">
                  <span className="hint">
                    {it.source} · {it.place} ·{' '}
                  </span>
                  {it.url ? (
                    <a href={it.url} target="_blank" rel="noreferrer noopener">
                      {it.title}
                    </a>
                  ) : (
                    it.title
                  )}{' '}
                  <span className={`tag ${it.sensitivity}`}>{it.sensitivity}</span>
                  <div className="src">
                    {it.dueAt ? `${it.kind === 'event' ? 'starts' : it.done ? 'done, was due' : 'due'} ${when(it.dueAt)} · ` : ''}
                    changed {when(it.updatedAt)}
                    {it.excerpt ? ` · ${it.excerpt}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
