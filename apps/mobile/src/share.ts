import { requireOptionalNativeModule } from 'expo';

// The home screen widgets and the watch app show the task list on their own, so they need to know where the
// server is and who is asking. The iPhone build carries a small native piece (modules/nef-bridge) that puts both
// where the widget can read them and sends them to the paired watch. Elsewhere (Android, Expo Go) it is absent
// and these do nothing.

const bridge = requireOptionalNativeModule<{
  setSession(url: string, token: string): void;
  clearSession(): void;
  reloadWidgets(): void;
}>('NefBridge');

/** Signed in: the widget and the watch may ask the server too. */
export const shareSession = (url: string, token: string) => bridge?.setSession(url.replace(/\/+$/, ''), token);
/** Signed out: they are told to forget it. */
export const forgetSession = () => bridge?.clearSession();
/** The list changed in the app, so the widgets read it again. */
export const refreshWidgets = () => bridge?.reloadWidgets();
