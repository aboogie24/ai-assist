import { ApiError, type Client, type ProactiveSettings } from '@ai-assist/core';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useEdges } from './layout';
import { notificationState, startNotifications } from './notify';
import { c, serif } from './screens';

// Notifications on the phone: every link a notification has to pass, each shown as working or not, so a silent
// day has a visible cause. Also where she is switched on to speak first, and to raise new mail.

type Phone = { allowed: boolean; canAsk: boolean; registered: boolean };

const text = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.');

export function Alerts({ api, onBack }: { api: Client; onBack: () => void }) {
  const edges = useEdges();
  const [phone, setPhone] = useState<Phone | null>(null);
  const [serverPush, setServerPush] = useState<boolean | null>(null);
  const [own, setOwn] = useState<ProactiveSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async () => {
    setPhone(await notificationState());
    await Promise.all([api.push().then((p) => setServerPush(p.phonePush)), api.proactive().then(setOwn)]).catch((err) => setError(text(err)));
  }, [api]);
  useEffect(() => {
    void look();
    // Coming back from the phone's Settings, the answer may have changed.
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void look());
    return () => sub.remove();
  }, [look]);

  const allow = async () => {
    if (phone?.canAsk) await startNotifications(api);
    else await Linking.openSettings().catch(() => {});
    await look();
  };
  const register = async () => {
    setBusy(true);
    await startNotifications(api);
    await look();
    setBusy(false);
  };
  const save = (patch: { enabled?: boolean; mailAlerts?: boolean }) => {
    setError(null);
    setNote(null);
    setOwn((now) => (now ? { ...now, ...patch } : now));
    api.setProactive(patch).then(setOwn, (err) => {
      setError(text(err));
      void look();
    });
  };
  const test = () => {
    setBusy(true);
    setError(null);
    setNote(null);
    api
      .testPush()
      .then(
        () => setNote(phone?.registered ? 'Sent. It should show within a few seconds.' : 'Sent to your browsers. This phone is not registered, so it will not show here.'),
        (err) => setError(text(err)),
      )
      .finally(() => setBusy(false));
  };

  const reach = phone?.allowed && (serverPush === false || phone.registered);
  return (
    <View style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]}>
      <View style={s.bar}>
        <Pressable onPress={onBack} style={s.chip} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={s.chipText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title}>Notifications</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]}>
        {error ? <Text style={s.error}>{error}</Text> : null}
        <View style={s.card}>
          <Row label="Allowed on this phone" ok={phone ? phone.allowed : null} bad={phone?.canAsk ? 'Not asked yet.' : 'Off in the phone\'s Settings.'} action={phone && !phone.allowed ? { label: phone.canAsk ? 'Allow' : 'Open Settings', run: allow } : undefined} />
          <Row label="Server can reach phones" ok={serverPush} bad="No Apple key on this server, so I can only check for news when the phone lets me. That is slow and sometimes never." />
          <Row label="This phone is registered" ok={phone && serverPush !== null ? phone.registered : null} bad={serverPush === false ? 'Nothing to register with until the server has its key.' : 'The server does not know this phone yet.'} action={phone && !phone.registered && phone.allowed && serverPush ? { label: 'Register', run: register } : undefined} />
          <View style={s.row}>
            <View style={s.grow}>
              <Text style={s.label}>On her own</Text>
              <Text style={own && !own.enabled ? s.bad : s.hint}>{!own ? ' ' : own.enabled ? 'I brief you each morning and raise what is due.' : 'Off, so nothing is sent.'}</Text>
            </View>
            <Switch value={own?.enabled ?? false} disabled={!own} onValueChange={(enabled) => save({ enabled })} trackColor={{ true: c.gold, false: c.line }} accessibilityLabel="On her own" />
          </View>
          <View style={[s.row, s.last]}>
            <View style={s.grow}>
              <Text style={s.label}>New mail that needs you</Text>
              <Text style={s.hint}>I read new mail from your connected Gmail and tell you who wrote. Private mail is left out.</Text>
            </View>
            <Switch value={Boolean(own?.enabled && own.mailAlerts)} disabled={!own?.enabled} onValueChange={(mailAlerts) => save({ mailAlerts })} trackColor={{ true: c.gold, false: c.line }} accessibilityLabel="New mail that needs you" />
          </View>
        </View>
        <Pressable onPress={test} disabled={busy} style={[s.button, busy && s.dim]} accessibilityRole="button">
          <Text style={s.buttonText}>Send a test</Text>
        </Pressable>
        {note ? <Text style={s.hint}>{note}</Text> : null}
        {own ? (
          <Text style={s.hint}>
            {own.enabled ? `Brief at ${own.briefAt} · ${own.quietStart === own.quietEnd ? 'no quiet hours' : `quiet ${own.quietStart} to ${own.quietEnd}`} · ${own.timezone}` : 'Times and quiet hours are set in the web app under Me → On her own.'}
            {own.enabled && !own.modelReady ? ' · no model is set up, so briefs cannot be written' : ''}
          </Text>
        ) : null}
        {phone && own && reach && own.enabled ? <Text style={s.hint}>Everything is in place. Only the title of a notification passes through Apple; the rest stays on your server.</Text> : null}
      </ScrollView>
    </View>
  );
}

function Row({ label, ok, bad, action }: { label: string; ok: boolean | null; bad: string; action?: { label: string; run: () => void } }) {
  return (
    <View style={s.row}>
      <View style={s.grow}>
        <Text style={s.label}>{label}</Text>
        {ok === false ? <Text style={s.bad}>{bad}</Text> : null}
        {ok === false && action ? (
          <Pressable onPress={action.run} style={[s.chip, s.act]} accessibilityRole="button">
            <Text style={s.chipText}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={[s.mark, { color: ok === null ? c.muted : ok ? c.ok : c.clay }]} accessibilityLabel={ok === null ? 'Checking' : ok ? 'Yes' : 'No'}>
        {ok === null ? '·' : ok ? '✓' : '✕'}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { color: c.text, fontSize: 20, fontFamily: serif },
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth },
  last: { borderBottomWidth: 0 },
  grow: { flex: 1, gap: 3 },
  label: { color: c.text, fontSize: 15 },
  hint: { color: c.muted, fontSize: 13, lineHeight: 19 },
  bad: { color: c.clay, fontSize: 13, lineHeight: 19 },
  error: { color: c.clay, fontSize: 13, lineHeight: 19 },
  mark: { fontSize: 18, fontWeight: '600', width: 22, textAlign: 'center' },
  chip: { borderColor: c.line, borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  act: { alignSelf: 'flex-start', marginTop: 5 },
  chipText: { color: c.text, fontSize: 13 },
  button: { borderColor: c.line, borderWidth: 1, borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  buttonText: { color: c.text, fontSize: 15 },
  dim: { opacity: 0.55 },
});
