import { createClient, type Nudge } from '@ai-assist/core';
import * as BackgroundTask from 'expo-background-task';
import { fetch as expoFetch } from 'expo/fetch';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

// Phone notifications for what she raises on her own: briefs, reviews and reminders.
// They are made on the phone itself. The app asks the owner's server what is new, while it is open and, when the
// phone allows, every so often in the background, and raises a notification for each new one. Nothing goes through
// Apple's or Google's push services, so nothing about them leaves the owner's network; the price is that a phone
// which has put the app fully to sleep shows them only when it next lets the app run.

export const URL_KEY = 'nef_server_url';
export const TOKEN_KEY = 'nef_token';
const SEEN_KEY = 'nef_nudges_seen';
const TASK = 'nefertiti-nudges';
const CHANNEL = 'nudges';

/**
 * The server address and session are read by the background check, which runs while the phone is locked.
 * So they are kept readable once the phone has been unlocked since it was switched on, and never leave this device.
 */
export const KEEP: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

// With the app in front the cards are already on screen, so no banner on top of them.
Notifications.setNotificationHandler({
  handleNotification: async () => {
    const front = AppState.currentState === 'active';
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

/** Asks once for leave to notify and turns the background check on. Safe to call on every start. */
export async function startNotifications(): Promise<void> {
  try {
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Briefs and reminders', importance: Notifications.AndroidImportance.DEFAULT });
    const now = await Notifications.getPermissionsAsync();
    const granted = now.granted || (now.canAskAgain && (await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: false, allowBadge: false } })).granted);
    if (!granted) return;
    if ((await BackgroundTask.getStatusAsync()) === BackgroundTask.BackgroundTaskStatus.Available) await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  } catch {
    // Without notifications the cards in the app still work.
  }
}

/** On sign-out: no more checks, and nothing left on the lock screen. */
export async function stopNotifications(): Promise<void> {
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
