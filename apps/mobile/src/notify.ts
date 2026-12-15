import { createClient, type Client, type Nudge } from '@ai-assist/core';
import * as BackgroundTask from 'expo-background-task';
import { fetch as expoFetch } from 'expo/fetch';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

// Phone notifications for what she raises on her own: briefs, reviews and reminders.
// Two ways, and the owner's server decides which.
// With an Apple push key on the server (iPhone only): the app hands the server the address Apple gave it, and the
// server sends each notification's title through Apple, which shows it at once, app open or not.
// Without one: they are made on the phone itself. The app asks the server what is new, while it is open and, when
// the phone allows, every so often in the background, and raises a notification for each new one. Nothing then
// goes through Apple's or Google's push services; the price is that a phone which has put the app fully to sleep
// shows them only when it next lets the app run.

export const URL_KEY = 'nef_server_url';
export const TOKEN_KEY = 'nef_token';
const SEEN_KEY = 'nef_nudges_seen';
// The address Apple gave this install, kept while the server is the one sending. Its presence means: raise nothing here.
const PUSHED_KEY = 'nef_push_device';
const TASK = 'nefertiti-nudges';
const CHANNEL = 'nudges';
/** What the server's test notification says. */
const TEST_TITLE = 'This is how I will reach you.';

/**
 * The server address and session are read by the background check, which runs while the phone is locked.
 * So they are kept readable once the phone has been unlocked since it was switched on, and never leave this device.
 */
export const KEEP: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

// With the app in front the cards are already on screen, so no banner on top of them.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    // The test asked for on the Notifications screen is the one thing shown over the app itself.
    const front = AppState.currentState === 'active' && notification.request.content.title !== TEST_TITLE;
    return { shouldShowBanner: !front, shouldShowList: !front, shouldPlaySound: false, shouldSetBadge: false };
  },
});

// Short forms of the nudges already dealt with, newest last. Kept small: the keychain is not for long values.
const short = (id: string) => id.replace(/-/g, '').slice(0, 12);
async function seen(): Promise<string[] | null> {
  try {
    const raw = await SecureStore.getItemAsync(SEEN_KEY, KEEP);
    return raw === null ? null : raw.split(',').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Takes the nudges the server holds now and raises a notification for each one not dealt with before.
 * The very first time nothing is raised: what was already waiting is not news. With `quiet`, nothing is raised
 * either (the app is in front and showing them), but they still count as dealt with.
 */
export async function noteNudges(list: Nudge[], quiet: boolean): Promise<number> {
  const before = await seen();
  const fresh = before === null ? [] : list.filter((n) => !before.includes(short(n.id)));
  const next = [...(before ?? []).filter((id) => !list.some((n) => short(n.id) === id)), ...list.map((n) => short(n.id))].slice(-60);
  // Saved first, so a check that is cut short never raises the same thing twice.
  await SecureStore.setItemAsync(SEEN_KEY, next.join(','), KEEP);
  if (quiet || fresh.length === 0) return 0;
  // The server already sent these through Apple: a second one made here would show each twice.
  if (await SecureStore.getItemAsync(PUSHED_KEY, KEEP).catch(() => null)) return 0;
  const { granted } = await Notifications.getPermissionsAsync();
  if (!granted) return 0;
  for (const n of fresh) {
    await Notifications.scheduleNotificationAsync({
      content: { title: n.title, body: n.text.length > 160 ? `${n.text.slice(0, 159)}…` : n.text, data: { nudgeId: n.id, messageId: n.messageId, url: n.url } },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
    });
  }
  return fresh.length;
}

// The background check. Defined when the app's code loads, which is also how the phone starts it with no screen.
TaskManager.defineTask(TASK, async () => {
  try {
    const [baseUrl, token] = await Promise.all([SecureStore.getItemAsync(URL_KEY, KEEP), SecureStore.getItemAsync(TOKEN_KEY, KEEP)]);
    if (!baseUrl || !token) return BackgroundTask.BackgroundTaskResult.Success;
    const api = createClient({ baseUrl, getToken: () => token, fetch: expoFetch as unknown as typeof fetch });
    await noteNudges(await api.nudges(), AppState.currentState === 'active');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    // Server out of reach (away from home, signed out): try again next time.
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * Hands the server this phone's address at Apple, if the server can send that way. Whether it can is the server's
 * answer; when it cannot (no key there, an older server, Android), the phone goes on making notifications itself.
 */
async function registerDevice(api: Client): Promise<void> {
  let pushed: string | null = null;
  try {
    if (Platform.OS === 'ios') {
      const device = await Notifications.getDevicePushTokenAsync();
      const token = typeof device.data === 'string' ? device.data.toLowerCase() : '';
      if (token && (await api.addPushDevice({ token, sandbox: __DEV__ })).phonePush) pushed = token;
    }
  } catch {
    // No address from Apple (a simulator, no network) or a server that does not know this call.
  }
  if (pushed) await SecureStore.setItemAsync(PUSHED_KEY, pushed, KEEP);
  else await SecureStore.deleteItemAsync(PUSHED_KEY, KEEP);
}

/** Asks once for leave to notify, registers for push and turns the background check on. Safe to call on every start. */
export async function startNotifications(api: Client): Promise<void> {
  try {
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Briefs and reminders', importance: Notifications.AndroidImportance.DEFAULT });
    const now = await Notifications.getPermissionsAsync();
    const granted = now.granted || (now.canAskAgain && (await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: false, allowBadge: false } })).granted);
    if (!granted) return;
    await registerDevice(api).catch(() => {});
    if ((await BackgroundTask.getStatusAsync()) === BackgroundTask.BackgroundTaskStatus.Available) await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  } catch {
    // Without notifications the cards in the app still work.
  }
}

/** On sign-out, while still signed in: the server forgets this phone, then no more checks and nothing left on the lock screen. */
export async function stopNotifications(api: Client): Promise<void> {
  try {
    const pushed = await SecureStore.getItemAsync(PUSHED_KEY, KEEP);
    if (pushed) {
      await api.removePushDevice(pushed).catch(() => {});
      await SecureStore.deleteItemAsync(PUSHED_KEY, KEEP);
    }
  } catch {
    // The server stops by itself once Apple reports the app gone.
  }
  try {
    if (await TaskManager.isTaskRegisteredAsync(TASK)) await BackgroundTask.unregisterTaskAsync(TASK);
    await Notifications.dismissAllNotificationsAsync();
    await SecureStore.deleteItemAsync(SEEN_KEY, KEEP);
  } catch {
    // Nothing to undo.
  }
}

/** Runs `open` when the owner taps a notification for a brief or review, so the app can show that reply. */
export function onNotificationTap(open: (messageId: string | null) => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    const id = r.notification.request.content.data?.messageId;
    open(typeof id === 'string' ? id : null);
  });
  return () => sub.remove();
}

/** Where notifications stand on this phone, for the Notifications screen. */
export async function notificationState(): Promise<{ allowed: boolean; canAsk: boolean; registered: boolean }> {
  const now = await Notifications.getPermissionsAsync().catch(() => null);
  const registered = Boolean(await SecureStore.getItemAsync(PUSHED_KEY, KEEP).catch(() => null));
  return { allowed: Boolean(now?.granted), canAsk: Boolean(now?.canAskAgain), registered };
}
