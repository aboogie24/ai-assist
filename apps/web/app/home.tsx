'use client';

import type { User } from '@ai-assist/core';
import { useState } from 'react';
import { Chat } from './chat';
import { Me } from './me';

export function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [tab, setTab] = useState<'talk' | 'me'>('talk');
  // Bumped whenever a conversation changes memory, so Me reloads when opened.
  const [memoryVersion, setMemoryVersion] = useState(0);

  return (
    <div className="app">
      <header className="bar">
        <div className="orb small" aria-hidden />
        <span className="mark">Nefertiti</span>
        <nav className="tabs" aria-label="Sections">
          <button className={tab === 'talk' ? 'on' : ''} onClick={() => setTab('talk')}>
            Talk
          </button>
          <button className={tab === 'me' ? 'on' : ''} onClick={() => setTab('me')}>
            Me
          </button>
        </nav>
        <button className="btn ghost sm" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      {/* Both stay mounted so a reply keeps streaming while you look at Me. */}
      <div className="pane" hidden={tab !== 'talk'}>
        <Chat user={user} onMemoryChanged={() => setMemoryVersion((v) => v + 1)} />
      </div>
      <div className="pane" hidden={tab !== 'me'}>
        <Me user={user} version={memoryVersion} active={tab === 'me'} />
      </div>
    </div>
  );
}
