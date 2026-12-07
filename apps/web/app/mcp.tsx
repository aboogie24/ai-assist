'use client';

import type { McpPage, McpPatch, McpServerInfo } from '@ai-assist/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from './api';

type Level = 'off' | 'read' | 'ask';
const LABEL: Record<Level, string> = { off: 'Off', read: 'Use freely', ask: 'Ask me first' };

/** Me → Connections: MCP servers, named in the server's settings or added here, and which of their tools she may use. */
export function McpServers({ active }: { active: boolean }) {
  const [page, setPage] = useState<McpPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!active) return;
    api.mcp().then(setPage, (err) => setError(errorText(err)));
  }, [active]);

  const change = (name: string, patch: McpPatch) => {
    setWorking(true);
    setError(null);
    api
      .setMcp(name, patch)
      .then(setPage, (err) => setError(errorText(err)))
      .finally(() => setWorking(false));
  };

  const run = (work: Promise<McpPage>, then?: () => void) => {
    setWorking(true);
    setError(null);
    work
      .then((next) => {
        setPage(next);
        then?.();
      }, (err) => setError(errorText(err)))
      .finally(() => setWorking(false));
  };

  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    const url = String(data.get('url') ?? '').trim();
    const token = String(data.get('token') ?? '').trim();
    if (!name || !url) return setError('Give the server a name and its address.');
    run(api.addMcp({ name, url, ...(token ? { token } : {}) }), () => {
      setAdding(false);
      setOpen(name);
    });
  };

  const startAdding = () => {
    setError(null);
    setAdding(true);
  };

  const stopAdding = () => {
    setError(null);
    setAdding(false);
  };

  const remove = (name: string) => {
    if (!window.confirm(`Remove ${name}? I will forget its address, its token and which of its tools you switched on.`)) return;
    run(api.removeMcp(name));
  };

  if (!page) return error ? <p className="error" role="alert">{error}</p> : null;
  return (
    <div className="mcp">
      <div className="panel-head">
        <h2>Outside tools (MCP)</h2>
        {page.servers.length > 0 && (
          <button className="chip gold" disabled={working} onClick={startAdding}>
            + Add a server
          </button>
        )}
      </div>
      <p className="hint">
        Other programs can offer me tools. Each tool starts off. One that only reads can be set to “Use freely”; one that changes something can only be set to “Ask me first”, which shows you a card with exactly what I would run and waits for you. I call at
        most {page.maxCalls} in a reply, never in a reply that reads the web or one I start on my own, and every call is listed under Activity. What a tool sends back goes to the model like anything else I read.
      </p>
      {adding && <AddServer working={working} error={error} onSubmit={add} onClose={stopAdding} />}
      {page.servers.length === 0 && (
        <div className="conn-add mcp-empty">
          <span>
            <strong>No servers yet.</strong> <span className="hint">Add one by its address, then choose which of its tools I may use.</span>
          </span>
          <button className="chip gold" disabled={working} onClick={startAdding}>
            + Add a server
          </button>
        </div>
      )}
      {page.servers.map((s) => (
        <Server key={s.name} server={s} working={working} open={open === s.name} onOpen={() => setOpen(open === s.name ? null : s.name)} onChange={(patch) => change(s.name, patch)} onRemove={() => remove(s.name)} />
      ))}
      <p className="hint">
        A server can also be named in the server’s <code>.env</code> (<code>MCP_SERVERS</code>, <code>MCP_TOKENS</code>).
      </p>
      {error && !adding && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** The form for a new server, in a dialog over the page: Escape, the close button or a click outside it cancels. */
function AddServer({ working, error, onSubmit, onClose }: { working: boolean; error: string | null; onSubmit: (e: FormEvent<HTMLFormElement>) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && !el.open) el.showModal();
    // Opening a dialog puts the keyboard on its first control, the close button: move it to the first field.
    el?.querySelector<HTMLInputElement>('input')?.focus();
  }, []);
  return (
    <dialog ref={box} className="modal" aria-labelledby="mcp-add-title" onClose={onClose} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form onSubmit={onSubmit}>
        <div className="panel-head">
          <strong id="mcp-add-title">Add a server</strong>
          <button className="modal-x" type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <label>
          Name
          <input name="name" placeholder="budget" maxLength={31} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus required />
          <span className="hint">Lower-case letters, digits and dashes. Its tool names start with it.</span>
        </label>
        <label>
          Address
          <input name="url" type="url" placeholder="https://example.com/mcp" maxLength={2000} autoComplete="off" spellCheck={false} required />
        </label>
        <label>
          <span>
            Token <span className="meta">optional</span>
          </span>
          <input name="token" type="password" placeholder="Only if the server asks for one" maxLength={4000} autoComplete="off" />
          <span className="hint">Kept encrypted on this server and never shown again.</span>
        </label>
        <p className="hint">Every tool of a new server starts off, so nothing runs until you switch it on.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="chip" type="button" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button className="chip gold" type="submit" disabled={working}>
            {working ? 'Adding…' : 'Add server'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Server({ server, working, open, onOpen, onChange, onRemove }: { server: McpServerInfo; working: boolean; open: boolean; onOpen: () => void; onChange: (patch: McpPatch) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const url = String(data.get('url') ?? '').trim();
    const token = String(data.get('token') ?? '').trim();
    if (!url && !token) return setEditing(false);
    onChange({ ...(url ? { url } : {}), ...(token ? { token } : {}) });
    setEditing(false);
  };
  const on = server.tools.filter((t) => t.level !== 'off').length;
  const all = (pick: (readOnly: boolean, level: Level) => Level) => onChange({ tools: Object.fromEntries(server.tools.map((t) => [t.name, pick(t.readOnly, t.level)])) });
  return (
    <div className="mcp-server">
      <div className="panel-head">
        <strong>
          {server.name} <span className="meta">{server.host}</span>
        </strong>
        <span className={`tag${server.problem ? ' private' : on ? ' ok' : ''}`}>{server.problem ? 'Not reachable' : on ? `${on} of ${server.tools.length} tools on` : `${server.tools.length} tools, all off`}</span>
      </div>
      {server.problem && <p className="hint">{server.problem}</p>}
      {!server.hasToken && <p className="hint">{server.added ? 'No token is saved for this server.' : 'No token is set for this server in MCP_TOKENS.'} That is fine only if it does not need one.</p>}
      {server.added ? (
        <div className="chips">
          <button className="chip" disabled={working} onClick={() => setEditing(!editing)}>
            {editing ? 'Cancel' : 'Change address or token'}
          </button>
          {server.hasToken && (
            <button className="chip" disabled={working} onClick={() => window.confirm(`Forget the token for ${server.name}?`) && onChange({ token: null })}>
              Forget token
            </button>
          )}
          <button className="chip" disabled={working} onClick={onRemove}>
            Remove
          </button>
        </div>
      ) : (
        <p className="hint">Named in the server’s settings, so its address and token are changed there.</p>
      )}
      {editing && (
        <form className="conn-form" onSubmit={save}>
          <input name="url" type="url" placeholder="New address (leave empty to keep it)" aria-label={`New address for ${server.name}`} maxLength={2000} autoComplete="off" spellCheck={false} />
          <input name="token" type="password" placeholder="New token (leave empty to keep it)" aria-label={`New token for ${server.name}`} maxLength={4000} autoComplete="off" />
          <button className="chip" type="submit" disabled={working}>
            Save
          </button>
          <p className="hint">Moving to a different host forgets the saved token and switches every tool off, since it is a different server.</p>
        </form>
      )}
      {!server.problem && (
        <>
          <div className="chips">
            <button className="chip" onClick={onOpen}>
              {open ? 'Hide tools' : 'Choose tools'}
            </button>
            <button className="chip" disabled={working} onClick={() => all((readOnly, level) => (readOnly ? 'read' : level))}>
              Use every read-only tool
            </button>
            <button className="chip" disabled={working || on === 0} onClick={() => all(() => 'off')}>
              All off
            </button>
            <button className={`chip${server.trusted ? ' on' : ''}`} aria-pressed={server.trusted} disabled={working} onClick={() => onChange({ trusted: !server.trusted })}>
              {server.trusted ? 'Runs on my own machines' : 'Not marked as mine'}
            </button>
            <button className={`chip${server.private ? ' on' : ''}`} aria-pressed={server.private} disabled={working} onClick={() => onChange({ private: !server.private })}>
              {server.private ? 'What it returns is private' : 'Not marked private'}
            </button>
          </div>
          <p className="hint">
            {server.trusted
              ? 'Marked as yours: I may use it even in a reply where you let me see private memories.'
              : 'Not marked as yours: I leave it out of any reply where you let me see private memories, so they cannot be passed on to it.'}
          </p>
          {server.private && <p className="hint">Marked private: I do not make memories from a reply that used it, and anything I remember from what you said in that turn is kept private. The reply itself still stays in the conversation.</p>}
          {open && (
            <ul className="mcp-tools">
              {server.tools.map((t) => (
                <li key={t.name}>
                  <div>
                    <span className="name">{t.name}</span> {t.readOnly ? <span className="tag normal">reads</span> : <span className={`tag${t.destructive ? ' private' : ''}`}>{t.destructive ? 'can destroy' : 'changes'}</span>}
                    <div className="src">{t.description}</div>
                  </div>
                  <select value={t.level} disabled={working} aria-label={`What I may do with ${t.name}`} onChange={(e) => onChange({ tools: { [t.name]: e.target.value as Level } })}>
                    <option value="off">{LABEL.off}</option>
                    {t.readOnly && <option value="read">{LABEL.read}</option>}
                    <option value="ask">{LABEL.ask}</option>
                  </select>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
