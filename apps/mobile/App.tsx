import { ApiError, createClient, type Client, type User } from '@ai-assist/core';
import { fetch as expoFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Atlas } from './src/atlas';
import { COLUMN, Divider, MAX_WIDTH, Pane, clampSplit, useEdges, useSideStrip, useSplit, useWide } from './src/layout';
import { Menu, TabBar, type MenuScreen, type Tab } from './src/tabs';
import { Presence, Stream, useDraft } from './src/screens';
import { Skills } from './src/skills';
import { Routines } from './src/routines';
import { Board } from './src/board';
import { Models } from './src/models';
import { useNudges } from './src/nudges';
import { forgetSession, refreshWidgets, shareSession } from './src/share';
import { Alerts } from './src/alerts';
import { KEEP, onNotificationTap, startNotifications, stopNotifications, TOKEN_KEY, URL_KEY } from './src/notify';
import { Schedule } from './src/schedule';
import { Tasks, lateCount, tasksSummary, useTasks } from './src/tasks';
import { useTalk } from './src/talk';
import { useVoice } from './src/voice';

// Point the app at your server, at home or on the internet, and sign in; it then opens to Presence, with the Stream a swipe up.
// The owner account is created in the web app first.

// React Native's own fetch cannot read a reply as it streams; Expo's can.
const streamingFetch = expoFetch as unknown as typeof fetch;

const c = { bg: '#0c0913', panel: '#17111f', panel2: '#201829', line: '#32273f', text: '#f1e9dd', muted: '#a093ad', gold: '#dba94a', clay: '#d2644a', ok: '#6fcf97' };

/** A release build can carry its owner's server address (EXPO_PUBLIC_SERVER_URL at build time), so the field starts filled in. */
const DEFAULT_URL = process.env.EXPO_PUBLIC_SERVER_URL ?? '';

export default function App() {
  return (
    <SafeAreaProvider style={s.root}>
      <Root />
    </SafeAreaProvider>
  );
}

function Root() {
  const edges = useEdges();
  const [ready, setReady] = useState(false);
  const [serverUrl, setServerUrl] = useState(DEFAULT_URL);
  /** The address a build carries or the last one used is shown as a line; the field appears when there is none or it is being changed. */
  const [editingUrl, setEditingUrl] = useState(false);
  const [password, setPassword] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const token = useRef<string | null>(null);

  const api = useMemo(
    () => createClient({ baseUrl: serverUrl.trim() || 'http://localhost:4000', getToken: () => token.current, fetch: streamingFetch }),
    [serverUrl],
  );

  // Restore the saved server address and session.
  useEffect(() => {
    (async () => {
      const [savedUrl, savedToken] = await Promise.all([SecureStore.getItemAsync(URL_KEY), SecureStore.getItemAsync(TOKEN_KEY)]);
      if (savedUrl) setServerUrl(savedUrl);
      if (savedUrl && savedToken) {
        token.current = savedToken;
        try {
          setUser(await createClient({ baseUrl: savedUrl, getToken: () => savedToken, fetch: streamingFetch }).me());
          // Saved again so the background check can read them while the phone is locked (older builds kept them unlocked-only).
          await Promise.all([SecureStore.setItemAsync(URL_KEY, savedUrl, KEEP), SecureStore.setItemAsync(TOKEN_KEY, savedToken, KEEP)]).catch(() => {});
          // Each time it opens signed in, so a widget or watch added later still gets them.
          shareSession(savedUrl, savedToken);
        } catch {
          token.current = null;
        }
      }
      setReady(true);
    })();
  }, []);

  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      const typed = serverUrl.trim().replace(/\/+$/, '');
      // With no http:// or https:// typed: a server at home (an IP address, localhost, a bare or .local name) is
      // plain http; anything else is on the internet, where it is https and a phone refuses plain http.
      const host = typed.replace(/^https?:\/\//i, '').split(/[/:]/)[0] ?? '';
      const atHome = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || !host.includes('.') || /\.local$/i.test(host);
      const roots = /^https?:\/\//i.test(typed) ? [typed] : atHome ? [`http://${typed}`] : [`https://${typed}`, `http://${typed}`];
      const connect = (baseUrl: string) => createClient({ baseUrl, getToken: () => token.current, fetch: streamingFetch });
      let base = '';
      let client = connect(roots[0]!);
      let status;
      let failure: unknown;
      // The web app's address works too: it forwards /api to the server.
      for (const candidate of roots.flatMap((root) => [root, `${root}/api`])) {
        try {
          client = connect(candidate);
          status = await client.authStatus();
          base = candidate;
          break;
        } catch (err) {
          // Keep the most telling failure: a server that answered beats an address nothing answered at.
          if (!(failure instanceof ApiError) || failure.status === 0 || failure.status === 404) failure = err;
        }
      }
      if (!status) {
        if (failure instanceof ApiError && failure.status === 404) throw new ApiError(404, 'not_found', 'No Nefertiti server answered at that address. Check it, or try the API address, which ends in :4000.');
        throw failure;
      }
      if (status.setupRequired) {
        setError('This server has no owner yet. Open the web app and set it up first.');
        return;
      }
      const session = await client.login({ password });
      token.current = session.token;
      await SecureStore.setItemAsync(URL_KEY, base, KEEP);
      await SecureStore.setItemAsync(TOKEN_KEY, session.token, KEEP);
      shareSession(base, session.token);
      setServerUrl(base);
      setPassword('');
      setUser(session.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    // Before signing out: the server is told to stop sending to this phone while it still knows who is asking.
    await stopNotifications(api);
    await api.logout().catch(() => {});
    token.current = null;
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    forgetSession();
    setUser(null);
  }

  if (ready && user) return <Home api={api} getToken={() => token.current} user={user} onSignOut={signOut} />;

  return (
    <KeyboardAvoidingView style={[s.shell, { paddingTop: edges.top, paddingLeft: 24 + edges.left, paddingRight: 24 + edges.right }]} behavior="padding">
      <StatusBar style="light" />
      <View style={s.orb} />
      <Text style={s.mark}>NEFERTITI</Text>

      {!ready ? (
        <ActivityIndicator color={c.gold} />
      ) : (
        <>
          <Text style={s.h1}>Welcome back.</Text>
          <View style={s.card}>
            {editingUrl || !serverUrl.trim() ? (
              <>
                <Text style={s.label}>Server address</Text>
                <TextInput
                  style={s.input}
                  value={serverUrl}
                  onChangeText={setServerUrl}
                  onFocus={() => setEditingUrl(true)}
                  placeholder="nefertiti.example.com"
                  placeholderTextColor={c.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  accessibilityLabel="Server address"
                />
                <Text style={s.hint}>Your server’s address, at home or on the internet.</Text>
              </>
            ) : (
              <View style={s.row}>
                <Text style={[s.label, s.known]} numberOfLines={1}>
                  {serverUrl.trim().replace(/^https?:\/\//i, '').replace(/\/api$/, '')}
                </Text>
                <Pressable onPress={() => setEditingUrl(true)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Change the server address">
                  <Text style={s.change}>Change</Text>
                </Pressable>
              </View>
            )}
            <Text style={s.label}>Password</Text>
            <TextInput style={s.input} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" />
            {error ? <Text style={s.error}>{error}</Text> : null}
            <Pressable style={[s.btn, busy && { opacity: 0.6 }]} onPress={signIn} disabled={busy || !serverUrl.trim() || !password}>
              <Text style={s.btnText}>{busy ? 'Signing in…' : 'Sign in'}</Text>
            </Pressable>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

/** Each pane keeps the window's inset on its outer side, and none where the two meet: the line between them takes that room. */
const FIRST = { right: 0 };
const SECOND = { left: 0 };

function Home({ api, getToken, user, onSignOut }: { api: Client; getToken: () => string | null; user: User; onSignOut: () => void }) {
  const talk = useTalk(api);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const voice = useVoice(api, useCallback(() => getTokenRef.current(), []));
  const reload = talk.reload;
  const nudges = useNudges(api, useCallback(() => void reload(), [reload]));
  const [lens, setLens] = useState<'presence' | 'stream' | 'atlas' | 'menu' | MenuScreen>('presence');
  const tasks = useTasks(api);
  const reloadTasks = tasks.reload;
  // She may have added or finished a task in the reply that just ended, so the list is read again.
  const talking = talk.busy;
  useEffect(() => {
    if (!talking) reloadTasks();
  }, [talking, reloadTasks]);
  // The widgets show the same list, so they read it again when it changes here.
  const openTasks = tasks.open;
  useEffect(() => {
    if (openTasks) refreshWidgets();
  }, [openTasks]);
  // A widget that is tapped opens the app with this address: straight to the task list.
  useEffect(() => {
    const open = (url?: string | null) => {
      if (url && /^[a-z0-9.+-]+:\/\/tasks\/?$/i.test(url)) {
        reloadTasks();
        setLens('tasks');
      }
    };
    void Linking.getInitialURL().then(open).catch(() => {});
    const sub = Linking.addEventListener('url', (event) => open(event.url));
    return () => sub.remove();
  }, [reloadTasks]);
  // Phone notifications for briefs and reminders: ask once, and open the day when one for a brief is tapped.
  useEffect(() => {
    void startNotifications(api);
    return onNotificationTap((messageId) => {
      if (messageId) {
        void reload();
        setLens('stream');
      }
    });
  }, [api, reload]);
  // One draft for whichever composer is on screen, so it outlives a change of layout.
  const draft = useDraft();
  const wide = useWide();
  const strip = useSideStrip();
  // Beside Presence, the day is what shows until something else is opened there.
  const side = lens === 'presence' ? 'stream' : lens;
  const tab: Tab = lens === 'presence' ? (wide ? 'day' : 'home') : lens === 'stream' ? 'day' : lens === 'atlas' ? 'atlas' : 'menu';
  const toTab = (next: Tab) => setLens(next === 'home' ? 'presence' : next === 'day' ? 'stream' : next);
  const toMenu = () => setLens('menu');
  // Android's back button goes one step up: from a screen opened from the menu to the menu, and from a tab to Home.
  // On Home (or, with two panes, on a tab) there is nowhere further up, so the phone does what it does: leave the app.
  // A sheet or card that is open closes first; it listens after this, and the latest listener is asked first.
  useEffect(() => {
    const up = lens === 'presence' ? null : lens === 'stream' || lens === 'atlas' || lens === 'menu' ? (wide ? null : 'presence') : 'menu';
    if (!up) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setLens(up);
      return true;
    });
    return () => back.remove();
  }, [lens, wide]);
  const presence = (
    <Presence talk={talk} draft={draft} beside={wide} voice={voice} nudges={nudges} userName={user.name} tasksLine={tasks.open ? tasksSummary(tasks.open) : null} onOpenStream={() => setLens('stream')} onOpenAtlas={() => setLens('atlas')} onOpenTasks={() => setLens('tasks')} />
  );
  const other =
    side === 'stream' ? (
      <Stream key="stream" talk={talk} draft={draft} beside={wide} />
    ) : side === 'menu' ? (
      <Menu key="menu" api={api} userName={user.name} lateTasks={tasks.open ? lateCount(tasks.open) : 0} onOpen={setLens} onSignOut={onSignOut} />
    ) : side === 'skills' ? (
      <Skills key="skills" api={api} onBack={toMenu} />
    ) : side === 'models' ? (
      <Models key="models" api={api} onBack={toMenu} />
    ) : side === 'board' ? (
      <Board key="board" api={api} onBack={toMenu} />
    ) : side === 'routines' ? (
      <Routines key="routines" api={api} onBack={toMenu} />
    ) : side === 'alerts' ? (
      <Alerts key="alerts" api={api} onBack={toMenu} />
    ) : side === 'schedule' ? (
      <Schedule key="schedule" api={api} tasks={tasks} onBack={toMenu} onOpenTasks={() => setLens('tasks')} />
    ) : side === 'tasks' ? (
      <Tasks key="tasks" api={api} tasks={tasks} onBack={toMenu} />
    ) : (
      <Atlas
        key="atlas"
        api={api}
        busy={talk.busy}
        onTalk={(entity) => {
          talk.setScope(entity);
          setLens('presence');
        }}
        onAsk={(entity, text) => {
          // Said about that one entry, and the conversation stays on it afterwards.
          if (talk.say(text, { entity })) {
            talk.setScope(entity);
            setLens('stream');
          }
        }}
        onReview={() => {
          if (talk.say('Review my week.', { review: true })) setLens('stream');
        }}
      />
    );
  // Where the line between the two panes stands. The window may have narrowed since it was last dragged.
  const split = useSplit();
  const [row, setRow] = useState(0);
  const share = clampSplit(split.share, row);
  // Under a bar along the bottom, a screen keeps only a little room: the bar itself clears the home indicator.
  const first = useMemo(() => ({ ...(wide ? FIRST : null), ...(strip ? null : { bottom: 8 }) }), [wide, strip]);
  const second = useMemo(() => ({ ...(wide ? SECOND : null), ...(strip ? null : { bottom: 8 }) }), [wide, strip]);
  // The two keyed panes keep their place in the tree whether one or both are showing, so opening or closing the
  // phone moves a screen without starting it again: what was typed, read or scrolled to is still there.
  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <View style={s.split} onLayout={(e) => setRow(e.nativeEvent.layout.width)}>
        {wide || lens === 'presence' ? (
          <View key="presence" style={[s.pane, wide && { flex: share }]}>
            <Pane edges={first}>{presence}</Pane>
          </View>
        ) : null}
        {wide ? <Divider key="divider" share={share} rowWidth={row} onMove={split.move} onRest={split.rest} line={c.line} grip={c.muted} active={c.gold} /> : null}
        {wide || lens !== 'presence' ? (
          <View key="other" style={[s.pane, wide && { flex: 1 - share }]}>
            <Pane edges={second}>{other}</Pane>
          </View>
        ) : null}
      </View>
      {/* With two panes Home is always showing, so it needs no tab. */}
      <TabBar tab={tab} onTab={toTab} side={strip} hide={wide ? ['home'] : []} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  // Two panes share the whole window, whatever is inset at its sides: evenly until the line between them is dragged, so it starts where a folding phone folds.
  split: { flex: 1, flexDirection: 'row', width: '100%', maxWidth: MAX_WIDTH, alignSelf: 'center', backgroundColor: c.bg },
  pane: { flex: 1, minWidth: 0 },
  shell: { flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 18 },
  orb: { width: 120, height: 120, borderRadius: 60, backgroundColor: c.gold, shadowColor: c.gold, shadowOpacity: 0.6, shadowRadius: 30, elevation: 12 },
  mark: { color: c.gold, letterSpacing: 3, fontSize: 13 },
  h1: { color: c.text, fontSize: 28, fontFamily: Platform.select({ ios: 'Palatino', default: 'serif' }) },
  card: { alignSelf: 'center', width: '100%', maxWidth: COLUMN - 120, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 16, padding: 18, gap: 10 },
  label: { color: c.muted, fontSize: 13 },
  value: { color: c.text, fontSize: 14 },
  hint: { color: c.muted, fontSize: 12 },
  known: { flex: 1, marginRight: 12 },
  change: { color: c.gold, fontSize: 13 },
  input: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 10, padding: 12, color: c.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  btn: { backgroundColor: c.gold, borderRadius: 999, padding: 12, alignItems: 'center', marginTop: 4 },
  btnText: { color: '#1b1206', fontWeight: '600' },
  ghost: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 18 },
  ghostText: { color: c.muted },
  error: { color: c.clay, fontSize: 13 },
});
