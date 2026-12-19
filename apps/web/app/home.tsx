'use client';

import type { Conversation, User } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Atlas } from './atlas';
import { BoardLens } from './board';
import { Chats, type Chat } from './chats';
import { Me } from './me';
import { Schedule } from './schedule';
import { Stream } from './stream';

export function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [lens, setLens] = useState<'stream' | 'atlas' | 'schedule' | 'board' | 'me'>('stream');
  // The conversations down the side of the Stream, and which one the main pane is showing.
  const [chats, setChats] = useState<Conversation[]>([]);
  const [chat, setChat] = useState<Chat>({ kind: 'today' });
  const [chatsOpen, setChatsOpen] = useState(true);
  const [replying, setReplying] = useState(false);
  const newChats = useRef(0);
  // Goes up when something is said in one conversation, so the whole-day view catches up when you return to it.
  const [saidElsewhere, setSaidElsewhere] = useState(0);
  const loadChats = useCallback(() => {
    api.conversations().then(setChats, () => {});
  }, []);
  useEffect(() => {
    loadChats();
    // On a narrow screen the list starts folded away, so the conversation has the room.
    if (window.matchMedia('(max-width: 760px)').matches) setChatsOpen(false);
  }, [loadChats]);
  /** On a narrow screen the list lies over the conversation, so choosing something puts it away. */
  const tuckAway = () => {
    if (window.matchMedia('(max-width: 760px)').matches) setChatsOpen(false);
  };
  const toToday = useCallback(() => setChat({ kind: 'today' }), []);
  // What the Stream's next messages are about, chosen on the Atlas.
  const [scope, setScope] = useState<{ id: string; name: string } | null>(null);
  // Words put in the Stream's message box from elsewhere, for the owner to finish and send. The number makes a repeat count again.
  const [compose, setCompose] = useState<{ text: string; n: number } | null>(null);
  // Bumped to have the Stream ask for a review of the week.
  const [reviewAsk, setReviewAsk] = useState(0);
  /** Something the Atlas wants said about one entry, with the conversation scoped to it. */
  const [ask, setAsk] = useState<{ n: number; text: string } | null>(null);
  // Coming back from Google's sign-in lands on Me, where Connections reports how it went.
  useEffect(() => {
    if (/[?&]connect(ed|_error)=/.test(window.location.search)) setLens('me');
  }, []);
  // A clicked notification: the Stream reply to bring into view. The number makes a repeat click count again.
  const [show, setShow] = useState<{ messageId: string | null; n: number } | null>(null);
  useEffect(() => {
    const open = (messageId: string | null) => {
      setLens('stream');
      // Briefs and reminders are shown on the whole-day view.
      setChat({ kind: 'today' });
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
  // The quick-ask bar talks into the day as a whole, so opening it goes there.
  useEffect(() => {
    if (presence) setChat({ kind: 'today' });
  }, [presence]);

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
          <button className={lens === 'schedule' ? 'on' : ''} onClick={() => setLens('schedule')}>
            Schedule
          </button>
          <button className={lens === 'board' ? 'on' : ''} onClick={() => setLens('board')}>
            Board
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
      <div className="pane with-chats" hidden={lens !== 'stream'}>
        <Chats
          list={chats}
          current={chat}
          open={chatsOpen}
          locked={replying}
          onToggle={() => setChatsOpen((o) => !o)}
          onToday={() => {
            toToday();
            tuckAway();
          }}
          onNew={() => {
            newChats.current += 1;
            setChat({ kind: 'chat', key: `new-${newChats.current}`, id: null, title: '' });
            tuckAway();
          }}
          onPick={(c) => {
            setChat({ kind: 'chat', key: c.id, id: c.id, title: c.title });
            tuckAway();
          }}
        />
        {/* The whole-day view stays mounted, so it keeps its place and its drafts while you look at one conversation. */}
        <div className="pane" hidden={chat.kind !== 'today'}>
          <Stream
            user={user}
            active={lens === 'stream' && chat.kind === 'today'}
            memoryVersion={memoryVersion}
            onMemoryChanged={bump}
            presenceOpen={presence}
            onPresenceClose={closePresence}
            scope={scope}
            onClearScope={() => setScope(null)}
            reviewAsk={reviewAsk}
            ask={ask}
            compose={compose}
            show={show}
            refresh={saidElsewhere}
            onActivity={loadChats}
            onBusy={setReplying}
          />
        </div>
        {chat.kind === 'chat' && (
          <div className="pane">
            <Stream
              key={chat.key}
              user={user}
              active={lens === 'stream'}
              memoryVersion={memoryVersion}
              onMemoryChanged={bump}
              presenceOpen={false}
              onPresenceClose={closePresence}
              scope={null}
              onClearScope={() => {}}
              reviewAsk={0}
              ask={null}
              show={null}
              chat={{ id: chat.id, title: chats.find((c) => c.id === chat.id)?.title ?? chat.title }}
              onChatStarted={(id) => setChat((now) => (now.kind === 'chat' && now.id === null ? { ...now, id } : now))}
              onActivity={() => {
                loadChats();
                setSaidElsewhere((n) => n + 1);
              }}
              onBusy={setReplying}
            />
          </div>
        )}
      </div>
      <div className="pane" hidden={lens !== 'atlas'}>
        <Atlas
          active={lens === 'atlas'}
          onTalk={(entity) => {
            setScope(entity);
            setChat({ kind: 'today' });
            setLens('stream');
          }}
          onAsk={(entity, text) => {
            setScope(entity);
            setAsk((a) => ({ n: (a?.n ?? 0) + 1, text }));
            setChat({ kind: 'today' });
            setLens('stream');
          }}
          onReview={() => {
            setReviewAsk((n) => n + 1);
            setChat({ kind: 'today' });
            setLens('stream');
          }}
        />
      </div>
      <div className="pane" hidden={lens !== 'schedule'}>
        <Schedule
          active={lens === 'schedule'}
          onAsk={(text) => {
            setCompose((old) => ({ text, n: (old?.n ?? 0) + 1 }));
            setChat({ kind: 'today' });
            setLens('stream');
          }}
        />
      </div>
      <div className="pane" hidden={lens !== 'board'}>
        <BoardLens active={lens === 'board'} />
      </div>
      <div className="pane" hidden={lens !== 'me'}>
        <Me user={user} version={memoryVersion} active={lens === 'me'} onChanged={bump} />
      </div>
    </div>
  );
}
