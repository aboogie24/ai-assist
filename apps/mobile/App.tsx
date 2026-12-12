import { ApiError, createClient, type Client, type User } from '@ai-assist/core';
import { fetch as expoFetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Atlas } from './src/atlas';
import { Presence, Stream } from './src/screens';
import { Skills } from './src/skills';
import { useNudges } from './src/nudges';
import { forgetSession, refreshWidgets, shareSession } from './src/share';
import { KEEP, onNotificationTap, startNotifications, stopNotifications, TOKEN_KEY, URL_KEY } from './src/notify';
import { Tasks, tasksSummary, useTasks } from './src/tasks';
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
    <KeyboardAvoidingView style={s.shell} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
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

function Home({ api, getToken, user, onSignOut }: { api: Client; getToken: () => string | null; user: User; onSignOut: () => void }) {
  const talk = useTalk(api);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const voice = useVoice(api, useCallback(() => getTokenRef.current(), []));
  const reload = talk.reload;
  const nudges = useNudges(api, useCallback(() => void reload(), [reload]));
  const [lens, setLens] = useState<'presence' | 'stream' | 'atlas' | 'skills' | 'tasks'>('presence');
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
  return (
    <>
      <StatusBar style="light" />
      {lens === 'presence' ? (
        <Presence talk={talk} voice={voice} nudges={nudges} userName={user.name} tasksLine={tasks.open ? tasksSummary(tasks.open) : null} onOpenStream={() => setLens('stream')} onOpenAtlas={() => setLens('atlas')} onOpenTasks={() => setLens('tasks')} />
      ) : lens === 'stream' ? (
        <Stream talk={talk} onOpenPresence={() => setLens('presence')} onOpenSkills={() => setLens('skills')} onSignOut={onSignOut} />
      ) : lens === 'skills' ? (
        <Skills api={api} onBack={() => setLens('stream')} />
      ) : lens === 'tasks' ? (
        <Tasks api={api} tasks={tasks} onBack={() => setLens('presence')} />
      ) : (
        <Atlas
          api={api}
          busy={talk.busy}
          onOpenPresence={() => setLens('presence')}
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
      )}
    </>
  );
}

const s = StyleSheet.create({
  shell: { flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 18 },
  orb: { width: 120, height: 120, borderRadius: 60, backgroundColor: c.gold, shadowColor: c.gold, shadowOpacity: 0.6, shadowRadius: 30, elevation: 12 },
  mark: { color: c.gold, letterSpacing: 3, fontSize: 13 },
  h1: { color: c.text, fontSize: 28, fontFamily: Platform.select({ ios: 'Palatino', default: 'serif' }) },
  card: { alignSelf: 'stretch', backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 16, padding: 18, gap: 10 },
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
