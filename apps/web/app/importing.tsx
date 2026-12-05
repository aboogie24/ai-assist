'use client';

import type { ImportSummary } from '@ai-assist/core';
import { useRef, useState } from 'react';
import { api, errorText } from './api';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Takes an export file back in. Choosing a file only reads it: nothing is added until "Add them" is pressed. */
export function ImportExport({ onImported }: { onImported: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [withConversations, setWithConversations] = useState(true);
  const [preview, setPreview] = useState<ImportSummary | null>(null);
  const [done, setDone] = useState<ImportSummary | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function read(chosen: File, conversations: boolean) {
    setError(null);
    setDone(null);
    setPreview(null);
    setWorking(true);
    try {
      setPreview(await api.importExport(chosen, { apply: false, conversations }));
    } catch (err) {
      setFile(null);
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  async function add() {
    if (!file) return;
    setError(null);
    setWorking(true);
    try {
      setDone(await api.importExport(file, { apply: true, conversations: withConversations }));
      setPreview(null);
      setFile(null);
      onImported();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(false);
    }
  }

  const nothing = preview && preview.memories.add === 0 && preview.conversations.add === 0;
  return (
    <>
      <p className="hint">
        Or bring an export back in, from this server or another. It only adds what is not here yet: nothing you have here is changed or removed, and memories you deleted stay deleted.
      </p>
      <div className="chips">
        <input
          ref={picker}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null;
            e.target.value = '';
            setFile(chosen);
            if (chosen) void read(chosen, withConversations);
          }}
        />
        <button type="button" className="chip" disabled={working} onClick={() => picker.current?.click()}>
          Import an export
        </button>
        <label className="inline">
          <input
            type="checkbox"
            checked={withConversations}
            disabled={working}
            onChange={(e) => {
              setWithConversations(e.target.checked);
              if (file) void read(file, e.target.checked);
            }}
          />{' '}
          Include conversations
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {working && !preview && <p className="hint">Reading…</p>}
      {preview && (
        <div className="src" role="status">
          <p>
            {file?.name}: exported {new Date(preview.exportedAt).toLocaleDateString()} by {preview.from}.
          </p>
          <p>
            Would add {plural(preview.memories.add, 'memory', 'memories')}
            {preview.memories.private > 0 ? ` (${preview.memories.private} private)` : ''}
            {withConversations ? ` and ${plural(preview.conversations.add, 'conversation')} with ${plural(preview.conversations.messages, 'message')}` : ''}.
          </p>
          <p className="hint">
            Left out: {preview.memories.alreadyHere} already here, {preview.memories.deleted} deleted in the export
            {withConversations ? `, ${plural(preview.conversations.alreadyHere, 'conversation')} already here` : ''}
            {preview.memories.unreadable + preview.conversations.unreadable > 0 ? `, ${preview.memories.unreadable + preview.conversations.unreadable} that could not be read` : ''}. The spending ledger, files and connections are
            not imported.
          </p>
          <div className="chips">
            <button type="button" className="chip" disabled={working || Boolean(nothing)} onClick={() => void add()}>
              {working ? 'Adding…' : nothing ? 'Nothing new to add' : 'Add them'}
            </button>
            <button
              type="button"
              className="chip"
              disabled={working}
              onClick={() => {
                setPreview(null);
                setFile(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {done && (
        <p className="hint" role="status">
          Added {plural(done.memories.add, 'memory', 'memories')}
          {done.conversations.add > 0 ? ` and ${plural(done.conversations.add, 'conversation')}` : ''}. Each added memory says "Imported from an export" in its history.
        </p>
      )}
    </>
  );
}
