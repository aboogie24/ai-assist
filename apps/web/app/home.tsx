'use client';

import type { User } from '@ai-assist/core';
import { useCallback, useEffect, useState } from 'react';
import { Atlas } from './atlas';
import { Me } from './me';
import { Stream } from './stream';

export function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [lens, setLens] = useState<'stream' | 'atlas' | 'me'>('stream');
  // What the Stream's next messages are about, chosen on the Atlas.
  const [scope, setScope] = useState<{ id: string; name: string } | null>(null);
  // Bumped to have the Stream ask for a review of the week.
  const [reviewAsk, setReviewAsk] = useState(0);
  // Coming back from Google's sign-in lands on Me, where Connections reports how it went.
  useEffect(() => {
    if (/[?&]connect(ed|_error)=/.test(window.location.search)) setLens('me');
  }, []);
  // A clicked notification: the Stream reply to bring into view. The number makes a repeat click count again.
  const [show, setShow] = useState<{ messageId: string | null; n: number } | null>(null);
  useEffect(() => {
    const open = (messageId: string | null) => {
      setLens('stream');
      setShow((old) => ({ messageId, n: (old?.n ?? 0) + 1 }));
    };
    // Opened by a notification when no tab was open.
    const asked = new URLSearchParams(window.location.search).get('open');
    if (asked && /^[0-9a-f-]{36}$/i.test(asked)) {
      open(asked);
      window.history.replaceState(null, '', window.location.pathname);
    }
    // Told by the notification handler when a tab was already open.
    if (!('serviceWorker' in navigator)) return;
    // Pick up a newer notification handler, if this browser has one installed.
    void navigator.serviceWorker.getRegistration('/sw.js').then((reg) => reg?.update()).catch(() => {});
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'nefertiti-open') open(typeof e.data.messageId === 'string' ? e.data.messageId : null);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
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
          <button className={lens === 'atlas' ? 'on' : ''} onClick={() => setLens('atlas')}>
            Atlas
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
        <Stream user={user} active={lens === 'stream'} memoryVersion={memoryVersion} onMemoryChanged={bump} presenceOpen={presence} onPresenceClose={closePresence} scope={scope} onClearScope={() => setScope(null)} reviewAsk={reviewAsk} show={show} />
      </div>
      <div className="pane" hidden={lens !== 'atlas'}>
        <Atlas
          active={lens === 'atlas'}
          onTalk={(entity) => {
            setScope(entity);
            setLens('stream');
          }}
          onReview={() => {
            setReviewAsk((n) => n + 1);
            setLens('stream');
          }}
        />
      </div>
      <div className="pane" hidden={lens !== 'me'}>
        <Me user={user} version={memoryVersion} active={lens === 'me'} onChanged={bump} />
      </div>
    </div>
  );
}
