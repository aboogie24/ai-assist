import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Animated, BackHandler, Platform, StyleSheet } from 'react-native';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

// How the app uses the window it is given. A phone, or the outer screen of a folding one, gets one screen at a time.
// A window wide enough for two (a folding phone opened, a tablet) gets two panes side by side, split down the middle
// so the fold falls in the gap between them. The window can change size while the app runs: the phone is opened or
// closed, or the app is put beside another one.

/** The narrowest window that gets two panes, and the shortest: below that height a pane has no room once the keyboard is up. */
const WIDE_WIDTH = 600;
const WIDE_HEIGHT = 500;
/** Past this the panes stop growing and the pair is centred. */
export const MAX_WIDTH = 1180;
/** Kept clear on each side of the line between two panes. */
export const GUTTER = 10;
/** The widest a single column of text or a form is allowed to get. */
export const COLUMN = 560;

/** True when the window has room for two panes. Read from the app's own window, never the screen. */
export function useWide(): boolean {
  const { width, height } = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  // Each pane is half the window less what is inset on its own side, so the narrower of the two decides.
  return width - 2 * Math.max(insets.left, insets.right) >= WIDE_WIDTH && height >= WIDE_HEIGHT;
}

/** An opened folding phone's strip for its clock and status icons, down the right side, is wide enough to hold the tabs. */
const STRIP_WIDTH = 64;

/** True when the tabs stand in that strip instead of along the bottom. */
export function useSideStrip(): boolean {
  const wide = useWide();
  const { right } = useSafeAreaInsets();
  return wide && right >= STRIP_WIDTH;
}

export type Edges = { /** Clear of the status bar and camera. */ top: number; /** Under the last control, clear of the home indicator. */ bottom: number; left: number; right: number };

const PaneEdges = createContext<Partial<Edges> | null>(null);

/** A pane of the two-pane layout says which of its sides the window's edges are on; the side facing the other pane has none. */
export function Pane({ edges, children }: { edges: Partial<Edges> | null; children: ReactNode }) {
  return <PaneEdges.Provider value={edges}>{children}</PaneEdges.Provider>;
}

/**
 * What a screen keeps clear on each side, taken from the window as it is now: each side has its own value, and they
 * change when the phone is opened, closed or turned.
 */
export function useEdges(): Edges {
  const insets = useSafeAreaInsets();
  const pane = useContext(PaneEdges);
  return useMemo(() => {
    const whole: Edges = {
      // Where nothing is inset at the top (a folding phone keeps its camera and clock down one side), a plain margin.
      top: Platform.OS === 'ios' ? Math.max(insets.top, 14) : insets.top + 10,
      // The home indicator needs less than its whole inset under a row of controls; with none, a plain margin.
      bottom: Platform.OS === 'ios' ? Math.max(insets.bottom - 6, 14) : insets.bottom + 14,
      left: insets.left,
      right: insets.right,
    };
    return pane ? { ...whole, ...pane } : whole;
  }, [insets.top, insets.bottom, insets.left, insets.right, pane]);
}

/**
 * Something laid over the screen that opened it: a sheet, or a screen of its own. It covers that screen's pane and no
 * more, so with two panes side by side it never lies across the fold and the other pane stays in use. A system modal
 * would take the whole window. Put it last inside the screen's outermost view.
 */
export function Over({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const shown = useRef(new Animated.Value(0)).current;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!visible) return;
    shown.setValue(0);
    Animated.timing(shown, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    // Android's back button closes it, as it would a modal.
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close.current();
      return true;
    });
    return () => back.remove();
  }, [visible, shown]);
  if (!visible) return null;
  // A screen reader is kept to what is on top, as a modal would keep it.
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: shown }]} accessibilityViewIsModal>
      {children}
    </Animated.View>
  );
}
