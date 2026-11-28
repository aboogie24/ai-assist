import { ApiError, createClient, type Health, type User } from '@ai-assist/core';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

// Phase 0 shell: point the app at your server on the same Wi-Fi, sign in, see that it is healthy.
// The owner account is created in the web app first.

const URL_KEY = 'nef_server_url';
const TOKEN_KEY = 'nef_token';
const c = { bg: '#0c0913', panel: '#17111f', panel2: '#201829', line: '#32273f', text: '#f1e9dd', muted: '#a093ad', gold: '#dba94a', clay: '#d2644a', ok: '#6fcf97' };

export default function App() {
  const [ready, setReady] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  const [password, setPassword] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const token = useRef<string | null>(null);

  const api = useMemo(
    () => createClient({ baseUrl: serverUrl.trim() || 'http://localhost:4000', getToken: () => token.current }),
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
          setUser(await createClient({ baseUrl: savedUrl, getToken: () => savedToken }).me());
        } catch {
          token.current = null;
        }
      }
      setReady(true);
    })();
  }, []);

  useEffect(() => {
    if (!user) return;
    api.health().then(setHealth).catch(() => setHealth(null));
  }, [user, api]);

  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      const status = await api.authStatus();
      if (status.setupRequired) {
        setError('This server has no owner yet. Open the web app and set it up first.');
        return;
      }
      const session = await api.login({ password });
      token.current = session.token;
      await SecureStore.setItemAsync(URL_KEY, serverUrl.trim());
      await SecureStore.setItemAsync(TOKEN_KEY, session.token);
      setPassword('');
      setUser(session.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api.logout().catch(() => {});
    token.current = null;
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    setUser(null);
    setHealth(null);
  }

  return (
    <KeyboardAvoidingView style={s.shell} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar style="light" />
      <View style={s.orb} />
      <Text style={s.mark}>NEFERTITI</Text>

      {!ready ? (
        <ActivityIndicator color={c.gold} />
      ) : user ? (
        <>
          <Text style={s.h1}>Hello, {user.name}.</Text>
          <View style={s.card}>
            <Row label="API server" value={health ? (health.ok ? 'Healthy' : 'Unhealthy') : 'Checking…'} good={health?.ok} />
            <Row label="Database" value={health ? (health.db ? 'Connected' : 'Unreachable') : 'Checking…'} good={health?.db} />
            <Row label="Version" value={health?.version ?? '…'} />
          </View>
          <Pressable style={s.ghost} onPress={signOut}>
            <Text style={s.ghostText}>Sign out</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={s.h1}>Welcome back.</Text>
          <View style={s.card}>
            <Text style={s.label}>Server address (same Wi-Fi)</Text>
            <TextInput
              style={s.input}
              value={serverUrl}
              onChangeText={setServerUrl}
              placeholder="http://192.168.1.20:4000"
              placeholderTextColor={c.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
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

function Row({ label, value, good }: { label: string; value: string; good?: boolean }) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={[s.value, good === true && { color: c.ok }, good === false && { color: c.clay }]}>{value}</Text>
    </View>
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
  input: { backgroundColor: c.panel2, borderColor: c.line, borderWidth: 1, borderRadius: 10, padding: 12, color: c.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  btn: { backgroundColor: c.gold, borderRadius: 999, padding: 12, alignItems: 'center', marginTop: 4 },
  btnText: { color: '#1b1206', fontWeight: '600' },
  ghost: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 18 },
  ghostText: { color: c.muted },
  error: { color: c.clay, fontSize: 13 },
});
