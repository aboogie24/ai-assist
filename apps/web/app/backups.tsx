'use client';

import type { BackupStatus } from '@ai-assist/core';
import { useEffect, useState } from 'react';
import { api, errorText } from './api';

const size = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Me → Backups: when the last ones were taken, whether each was proved, and a way to take one now. */
export function Backups({ active }: { active: boolean }) {
  const [s, setS] = useState<BackupStatus | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    api.backups().then(setS, (err) => setError(errorText(err)));
  }, [active]);

  async function runNow() {
    setWorking(true);
    setError(null);
    try {
      setS(await api.runBackup());
    } catch (err) {
      setError(errorText(err));
      api.backups().then(setS, () => {});
    } finally {
      setWorking(false);
    }
  }

  const latest = s?.backups[0];
  return (
    <>
      <h2>Backups</h2>
      {!s ? (
        <p className="hint">{error ?? '…'}</p>
      ) : !s.enabled ? (
        <p className="hint">Backups are off. {s.reason}</p>
      ) : (
        <>
          <p className="hint">
            Every night at {s.at} your time I save everything (the database, your files, and the keys that unlock your connections) as one encrypted file, then prove it by restoring it into a scratch database. The last {s.keep} are kept. They
            can only be opened with your backup passphrase; if that is lost, so are they.
          </p>
          {s.lastError && (
            <p className="error" role="alert">
              The last backup failed: {s.lastError}
            </p>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="chips">
            <button type="button" className="chip" disabled={working || s.running} onClick={() => void runNow()}>
              {working || s.running ? 'Backing up and checking…' : 'Back up now'}
            </button>
            {latest ? <span className="hint">Latest: {when(latest.createdAt)}</span> : <span className="hint">None taken yet.</span>}
          </div>
          {s.backups.length > 0 && (
            <ul className="facts">
              {s.backups.slice(0, 14).map((b) => (
                <li key={b.name} className="fact">
                  {when(b.createdAt)} <span className="hint">· {size(b.bytes)} · {b.rows.facts ?? 0} memories, {b.rows.messages ?? 0} messages</span>{' '}
                  <span className={`tag ${b.verified ? 'ok' : 'private'}`}>{b.verified ? 'restore checked' : 'not checked'}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
