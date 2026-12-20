'use client';

import type { Conversation, User } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Atlas } from './atlas';
import { BoardLens } from './board';
import { Chats, type Chat } from './chats';
import { Icon, type IconName } from './icons';
import { Me } from './me';
import { Schedule } from './schedule';
import { Stream } from './stream';
import { TodayRail } from './today-rail';

type Lens = 'stream' | 'atlas' | 'schedule' | 'board' | 'me';
const LENSES: { id: Lens; label: string; icon: IconName }[] = [
  { id: 'stream', label: 'Stream', icon: 'stream' },
  { id: 'atlas', label: 'Atlas', icon: 'atlas' },
  { id: 'schedule', label: 'Schedule', icon: 'schedule' },
  { id: 'board', label: 'Board', icon: 'board' },
  { id: 'me', label: 'Me', icon: 'me' },
];
/** Below this width the side menu is a drawer and the lenses sit in a bar along the bottom. */
const NARROW = '(max-width: 899px)';

export function Home({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [lens, setLens] = useState<Lens>('stream');
  // The conversations down the side of the Stream, and which one the main pane is showing.
  const [chats, setChats] = useState<Conversation[]>([]);
  const [chat, setChat] = useState<Chat>({ kind: 'today' });
  // The side menu as a drawer, on a narrow screen.
  const [menuOpen, setMenuOpen] = useState(false);
  // This month's spend against the cap, shown at the foot of the side menu.
  const [spend, setSpend] = useState<{ spent: number; budget: number } | null>(null);
  const loadSpend = useCallback(() => {
    api.usage().then((u) => setSpend(u.budgetUsd > 0 ? { spent: u.monthSpendUsd, budget: u.budgetUsd } : null), () => {});
  }, []);
  const [replying, setReplying] = useState(false);
  const newChats = useRef(0);
  // Goes up when something is said in one conversation, so the whole-day view catches up when you return to it.
  const [saidElsewhere, setSaidElsewhere] = useState(0);
  const loadChats = useCallback(() => {
    api.conversations().then(setChats, () => {});
  }, []);
  useEffect(() => {
    loadChats();
    loadSpend();
  }, [loadChats, loadSpend]);
  /** On a narrow screen the menu lies over the page, so choosing something puts it away. */
  const tuckAway = () => setMenuOpen(false);
  const go = (to: Lens) => {
    setLens(to);
    tuckAway();
  };
  // Escape closes the drawer.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  // Widening the window past the drawer's width leaves no drawer to be open.
  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const onChange = () => {
      if (!mq.matches) setMenuOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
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

  const pct = spend ? Math.min(100, (spend.spent / spend.budget) * 100) : 0;
  const here = LENSES.find((l) => l.id === lens)!;

  return (
    <div className="app">
      <aside className={`side${menuOpen ? ' open' : ''}`} aria-label="Menu">
        <div className="side-brand">
          <span className="orb small" aria-hidden />
          <span className="mark">Nefertiti</span>
          <button className="icon-btn side-close" onClick={tuckAway} aria-label="Close menu">
            <Icon name="close" />
          </button>
        </div>
        <button
          className="side-ask"
          onClick={() => {
            setPresence(true);
            tuckAway();
          }}
        >
          <span>Ask Nefertiti</span>
          <kbd>⌘K</kbd>
        </button>
        <nav className="side-nav" aria-label="Lenses">
          {LENSES.filter((l) => l.id !== 'me').map((l) => (
            <button key={l.id} className={`side-link${lens === l.id ? ' on' : ''}`} aria-current={lens === l.id ? 'page' : undefined} onClick={() => go(l.id)}>
              <Icon name={l.icon} />
              {l.label}
            </button>
          ))}
        </nav>
        <Chats
          list={chats}
          current={lens === 'stream' ? chat : null}
          locked={replying}
          onToday={() => {
            toToday();
            go('stream');
          }}
          onNew={() => {
            newChats.current += 1;
            setChat({ kind: 'chat', key: `new-${newChats.current}`, id: null, title: '' });
            go('stream');
          }}
          onPick={(c) => {
            setChat({ kind: 'chat', key: c.id, id: c.id, title: c.title });
            go('stream');
          }}
        />
        <div className="side-foot">
          {spend && (
            <div className="side-spend" title="Model spend this month against your cap">
              <div>
                <span>Budget this month</span>
                <span>
                  ${spend.spent.toFixed(spend.spent < 10 ? 2 : 0)} of ${spend.budget.toFixed(0)}
                </span>
              </div>
              <div className="meter" role="img" aria-label={`${Math.round(pct)}% of this month's budget spent`}>
                <i style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
          <button className={`side-link${lens === 'me' ? ' on' : ''}`} aria-current={lens === 'me' ? 'page' : undefined} onClick={() => go('me')}>
            <span className="avatar" aria-hidden>
              {user.name.trim().charAt(0).toUpperCase() || '·'}
            </span>
            Me and settings
          </button>
          <button className="side-link quiet" onClick={onSignOut}>
            <Icon name="out" />
            Sign out
          </button>
        </div>
      </aside>
      {menuOpen && <button className="side-scrim" aria-label="Close menu" onClick={tuckAway} />}
      <div className="main">
        {/* On a narrow screen: the way into the menu, where you are, and the quick-ask bar. */}
        <header className="topbar">
          <button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu" aria-expanded={menuOpen}>
            <Icon name="menu" />
          </button>
          <span className="topbar-title">{lens === 'stream' && chat.kind === 'chat' ? chat.title || 'New chat' : here.label}</span>
          <button className="icon-btn" onClick={() => setPresence(true)} aria-label="Ask Nefertiti">
            <Icon name="search" />
          </button>
        </header>
      {/* Both stay mounted so a reply keeps streaming while you look at Me. */}
      <div className="pane with-rail" hidden={lens !== 'stream'}>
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
            onActivity={() => {
              loadChats();
              loadSpend();
            }}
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
                loadSpend();
                setSaidElsewhere((n) => n + 1);
              }}
              onBusy={setReplying}
            />
          </div>
        )}
        {chat.kind === 'today' && <TodayRail active={lens === 'stream'} refresh={saidElsewhere + memoryVersion} onOpenSchedule={() => go('schedule')} />}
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
        <nav className="tabbar" aria-label="Lenses">
          {LENSES.map((l) => (
            <button key={l.id} className={lens === l.id ? 'on' : ''} aria-current={lens === l.id ? 'page' : undefined} onClick={() => go(l.id)}>
              <Icon name={l.icon} />
              {l.label}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
