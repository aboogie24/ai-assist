'use client';

import type { User } from '@ai-assist/core';
import { useCallback, useEffect, useState } from 'react';
import { Me } from './me';
import { Stream } from './stream';

export function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [lens, setLens] = useState<'stream' | 'me'>('stream');
  // Coming back from Google's sign-in lands on Me, where Connections reports how it went.
  useEffect(() => {
    if (/[?&]connect(ed|_error)=/.test(window.location.search)) setLens('me');
  }, []);
  const [presence, setPresence] = useState(false);
  // Bumped whenever memory changes anywhere, so the other view reloads when opened.
  const [memoryVersion, setMemoryVersion] = useState(0);
  const bump = useCallback(() => setMemoryVersion((v) => v + 1), []);
  const closePresence = useCallback(() => setPresence(false), []);

  // Cmd/Ctrl+K opens Presence from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPresence((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <header className="bar">
        <button className="orb small orb-btn" onClick={() => setPresence(true)} aria-label="Ask Nefertiti" title="Ask Nefertiti (⌘K)" />
        <span className="mark">Nefertiti</span>
        <button className="kbd" onClick={() => setPresence(true)}>
          Ask <kbd>⌘K</kbd>
        </button>
        <nav className="tabs" aria-label="Lenses">
          <button className={lens === 'stream' ? 'on' : ''} onClick={() => setLens('stream')}>
            Stream
          </button>
          <button className={lens === 'me' ? 'on' : ''} onClick={() => setLens('me')}>
            Me
          </button>
        </nav>
        <button className="btn ghost sm" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      {/* Both stay mounted so a reply keeps streaming while you look at Me. */}
      <div className="pane" hidden={lens !== 'stream'}>
        <Stream user={user} active={lens === 'stream'} memoryVersion={memoryVersion} onMemoryChanged={bump} presenceOpen={presence} onPresenceClose={closePresence} />
      </div>
      <div className="pane" hidden={lens !== 'me'}>
        <Me user={user} version={memoryVersion} active={lens === 'me'} onChanged={bump} />
      </div>
    </div>
  );
}
