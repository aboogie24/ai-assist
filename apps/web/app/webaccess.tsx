'use client';

import type { WebSettings, WebUse } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

/** A web address shown short: the site, and the start of the path. */
export const shortUrl = (url: string) => {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return u.hostname.replace(/^www\./, '') + (path.length > 24 ? `${path.slice(0, 24)}…` : path);
  } catch {
    return url.slice(0, 40);
  }
};
const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** Under a reply: the pages it rests on. Only real web addresses become links. */
export function Sources({ web }: { web: WebUse }) {
  const sources = web.sources.filter((s) => isWeb(s.url));
  const did = [web.searches > 0 ? `${web.searches} ${web.searches === 1 ? 'search' : 'searches'}` : '', web.fetches > 0 ? `${web.fetches} ${web.fetches === 1 ? 'page' : 'pages'} read` : ''].filter(Boolean).join(', ');
  return (
    <div className="sources">
      <span className="meta">From the web{did ? ` · ${did}` : ''}</span>
      {sources.length > 0 && (
        <div className="chips tight">
          {sources.map((s) => (
            <a key={s.url} className="chip source" href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>
              {s.title && s.title !== s.url ? s.title.slice(0, 60) : shortUrl(s.url)}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** Me → Connections: the switch for web access, and what turning it on means. */
export function WebAccess({ active, onChange }: { active: boolean; onChange?: (settings: WebSettings) => void }) {
  const [settings, setSettings] = useState<WebSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!active) return;
    api.webAccess().then(setSettings, (err) => setError(errorText(err)));
  }, [active]);

  const set = (enabled: boolean) => {
    setWorking(true);
    setError(null);
    api
      .setWebAccess(enabled)
      .then(
        (next) => {
          setSettings(next);
          onChange?.(next);
        },
        (err) => setError(errorText(err)),
      )
      .finally(() => setWorking(false));
  };

  if (!settings) return error ? <p className="error" role="alert">{error}</p> : null;
  return (
    <div className="webaccess">
      <div className="panel-head">
        <h2>The web</h2>
        <button className={`chip${settings.enabled ? ' on' : ''}`} aria-pressed={settings.enabled} disabled={working || !settings.available} onClick={() => set(!settings.enabled)}>
          {settings.enabled ? 'On' : 'Off'}
        </button>
      </div>
      <p className="hint">
        {settings.enabled ? 'I can search the web and read pages when a question needs it. ' : 'Off: I answer only from what I know and what you have given me. Turn it on and I can search the web and read pages when a question needs it. '}
        A reply that uses the web never sees your private memories or notes and cannot propose events, cards or email, so nothing a page says can reach them. I read only pages you name or that a search returned, at most {settings.maxUses}{' '}
        {settings.maxUses === 1 ? 'search' : 'searches'} and {settings.maxUses} {settings.maxUses === 1 ? 'page' : 'pages'} a reply. Searches are run by Anthropic and what I search for leaves your server; every query and address is listed under
        Activity.
      </p>
      {!settings.available && <p className="hint">No model is connected yet, so there is nothing to search with.</p>}
      {settings.blockedDomains.length > 0 && <p className="hint">Never searched or read: {settings.blockedDomains.join(', ')}.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
