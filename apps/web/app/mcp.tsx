'use client';

import type { McpPage, McpPatch, McpServerInfo } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

type Level = 'off' | 'read' | 'ask';
const LABEL: Record<Level, string> = { off: 'Off', read: 'Use freely', ask: 'Ask me first' };

/** Me → Connections: MCP servers named in the server's settings, and which of their tools she may use. */
export function McpServers({ active }: { active: boolean }) {
  const [page, setPage] = useState<McpPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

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

  if (!page) return error ? <p className="error" role="alert">{error}</p> : null;
  return (
    <div className="mcp">
      <h2>Outside tools (MCP)</h2>
      <p className="hint">
        Other programs can offer me tools. Each tool starts off. One that only reads can be set to “Use freely”; one that changes something can only be set to “Ask me first”, which shows you a card with exactly what I would run and waits for you. I call at
        most {page.maxCalls} in a reply, never in a reply that reads the web or one I start on my own, and every call is listed under Activity. What a tool sends back goes to the model like anything else I read.
      </p>
      {page.servers.length === 0 && (
        <p className="hint">
          None yet. Add one to the server’s <code>.env</code> as <code>MCP_SERVERS=name=https://address/mcp</code>, its token as <code>MCP_TOKENS=name=token</code>, and restart.
        </p>
      )}
      {page.servers.map((s) => (
        <Server key={s.name} server={s} working={working} open={open === s.name} onOpen={() => setOpen(open === s.name ? null : s.name)} onChange={(patch) => change(s.name, patch)} />
      ))}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

function Server({ server, working, open, onOpen, onChange }: { server: McpServerInfo; working: boolean; open: boolean; onOpen: () => void; onChange: (patch: McpPatch) => void }) {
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
      {!server.hasToken && <p className="hint">No token is set for this server in MCP_TOKENS. That is fine only if it does not need one.</p>}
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
