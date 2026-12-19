import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLUMN, useEdges } from './layout';
import { c, serif } from './screens';

// The app's four places as tabs. On a phone they are a bar along the bottom. An opened folding phone keeps a strip
// down one side for its clock and status icons, which the app otherwise leaves empty: there the tabs stand in that
// strip, under the clock, and the screens keep the height the bar would have taken.

export type Tab = 'home' | 'day' | 'atlas' | 'menu';

type Icon = { /** Apple's symbol, and its filled form for the tab that is open. */ ios: SFSymbol; iosOn: SFSymbol; /** The Material symbol Android shows in its place. */ android: 'home' | 'calendar_today' | 'map' | 'menu'; /** Shown if the phone has neither. */ mark: string };

const TABS: { id: Tab; label: string; icon: Icon; hint: string }[] = [
  { id: 'home', label: 'Home', icon: { ios: 'house', iosOn: 'house.fill', android: 'home', mark: '◉' }, hint: 'Ask or tell me something' },
  { id: 'day', label: 'Day', icon: { ios: 'calendar', iosOn: 'calendar', android: 'calendar_today', mark: '▤' }, hint: 'Your day: what was said and done' },
  { id: 'atlas', label: 'Atlas', icon: { ios: 'map', iosOn: 'map.fill', android: 'map', mark: '◎' }, hint: 'The people, projects and topics I know' },
  { id: 'menu', label: 'Menu', icon: { ios: 'line.3.horizontal', iosOn: 'line.3.horizontal', android: 'menu', mark: '☰' }, hint: 'Your board, tasks, routines, skills, models and alerts' },
];

/** Below the clock and status icons at the top of the side strip. */
const STRIP_TOP = 150;

export function TabBar({ tab, onTab, side, hide = [] }: { tab: Tab; onTab: (tab: Tab) => void; /** Stand in the strip down the right side instead of along the bottom. */ side: boolean; /** Tabs left out, because what they open is already on screen. */ hide?: Tab[] }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={side ? [s.strip, { width: insets.right, top: Math.max(insets.top, STRIP_TOP) }] : [s.bar, { paddingBottom: Platform.OS === 'ios' ? Math.max(insets.bottom - 8, 6) : insets.bottom + 6, paddingLeft: insets.left, paddingRight: insets.right }]} accessibilityRole="tablist">
      {TABS.filter((t) => !hide.includes(t.id)).map((t) => {
        const on = t.id === tab;
        return (
          <Pressable key={t.id} style={side ? s.stripItem : s.item} onPress={() => onTab(t.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t.label} accessibilityHint={t.hint}>
            {/* Keyed, so the tint is drawn fresh: Android kept the corners square when it was added to a view already there. */}
            <View key={on ? 'on' : 'off'} style={[s.mark, on && s.markOn]}>
              <SymbolView
                name={{ ios: on ? t.icon.iosOn : t.icon.ios, android: t.icon.android }}
                size={22}
                weight={on ? 'semibold' : 'regular'}
                tintColor={on ? c.gold : c.muted}
                fallback={<Text style={[s.markText, on && s.on]}>{t.icon.mark}</Text>}
              />
            </View>
            <Text style={[s.label, on && s.on]} numberOfLines={1}>
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export type MenuScreen = 'board' | 'tasks' | 'routines' | 'skills' | 'models' | 'alerts';

const ROWS: { id: MenuScreen; label: string; hint: string }[] = [
  { id: 'board', label: 'Board', hint: 'Your own lists of cards' },
  { id: 'tasks', label: 'Tasks', hint: 'What you asked to be reminded of' },
  { id: 'routines', label: 'Routines', hint: 'What I do again and again at a set time' },
  { id: 'skills', label: 'Skills', hint: 'Switch them on and off, export and import' },
  { id: 'models', label: 'Models', hint: 'Which model answers each kind of message' },
  { id: 'alerts', label: 'Alerts', hint: 'Whether I can notify you on this phone, and what about' },
];

/** The Menu tab: everything that is not the day or the Atlas, and signing out. */
export function Menu({ onOpen, onSignOut }: { onOpen: (screen: MenuScreen) => void; onSignOut: () => void }) {
  const edges = useEdges();
  return (
    <View style={[s.screen, { paddingTop: edges.top, paddingLeft: edges.left, paddingRight: edges.right }]}>
      <View style={s.head}>
        <Text style={s.title}>Menu</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 24 + edges.bottom }]}>
        {ROWS.map((r) => (
          <Pressable key={r.id} style={s.row} onPress={() => onOpen(r.id)} accessibilityRole="button" accessibilityLabel={r.label} accessibilityHint={r.hint}>
            <View style={s.grow}>
              <Text style={s.rowName}>{r.label}</Text>
              <Text style={s.rowHint}>{r.hint}</Text>
            </View>
            <Text style={s.go}>›</Text>
          </Pressable>
        ))}
        <Pressable
          style={[s.row, s.out]}
          onPress={() => Alert.alert('Sign out?', 'You will need your password to come back in.', [{ text: 'Stay', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: onSignOut }])}
          accessibilityRole="button"
        >
          <Text style={s.outText}>Sign out</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', backgroundColor: c.bg, borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  item: { flex: 1, alignItems: 'center', gap: 1, minHeight: 48 },
  strip: { position: 'absolute', right: 0, alignItems: 'center', gap: 6 },
  stripItem: { alignItems: 'center', justifyContent: 'center', minWidth: 64, minHeight: 60, gap: 2 },
  mark: { width: 52, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  markOn: { backgroundColor: 'rgba(219,170,74,0.16)' },
  markText: { color: c.muted, fontSize: 17 },
  label: { color: c.muted, fontSize: 11, fontWeight: '600' },
  on: { color: c.gold },
  screen: { flex: 1, backgroundColor: c.bg },
  head: { paddingHorizontal: 14, paddingBottom: 10, borderBottomColor: c.line, borderBottomWidth: 1 },
  title: { color: c.text, fontFamily: serif, fontSize: 20 },
  body: { padding: 16, gap: 10, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 },
  grow: { flex: 1 },
  rowName: { color: c.text, fontSize: 15 },
  rowHint: { color: c.muted, fontSize: 12, marginTop: 2 },
  go: { color: c.gold, fontSize: 20 },
  out: { marginTop: 8, justifyContent: 'center' },
  outText: { color: c.clay, fontSize: 15 },
});
