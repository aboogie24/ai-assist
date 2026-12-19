import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, Platform, StyleSheet, View, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

// How the app uses the window it is given. A phone, or the outer screen of a folding one, gets one screen at a time.
// A window wide enough for two (a folding phone opened, a tablet) gets two panes side by side, split down the middle
// so the fold falls in the gap between them, until the line between them is dragged to give one side more room. The window can change size while the app runs: the phone is opened or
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

// The line between two panes can be dragged. It starts in the middle, where a folding phone folds.

const SPLIT_MIDDLE = 0.5;
/** Neither pane is dragged narrower than this share of the window, or than this many points. */
const SPLIT_LEAST = 0.32;
const PANE_LEAST = 280;
/** Left this close to the middle, the line settles on it, so it is easy to put back on the fold. */
const SPLIT_SNAP = 0.02;
/** One step for a screen reader's adjust gesture. */
const SPLIT_STEP = 0.05;
const SPLIT_KEY = 'nefertiti.split';
const DOUBLE_TAP_MS = 300;

/** The first pane's share, kept within what both panes need in a row this wide. */
export function clampSplit(share: number, rowWidth = 0): number {
  if (!Number.isFinite(share)) return SPLIT_MIDDLE;
  const least = Math.min(SPLIT_MIDDLE, Math.max(SPLIT_LEAST, rowWidth > 0 ? PANE_LEAST / rowWidth : 0));
  return Math.min(1 - least, Math.max(least, share));
}

/**
 * The first pane's share of the row, as the person last left it, and how to move it. It is remembered on this phone.
 * The position is not a secret: the secure store is simply the one place the app already keeps things.
 */
export function useSplit(): { share: number; move: (share: number) => void; rest: (share: number) => void } {
  const [share, setShare] = useState(SPLIT_MIDDLE);
  const touched = useRef(false);
  useEffect(() => {
    SecureStore.getItemAsync(SPLIT_KEY)
      .then((saved) => {
        if (saved != null && !touched.current) setShare(clampSplit(Number(saved)));
      })
      .catch(() => {});
  }, []);
  return useMemo(
    () => ({
      share,
      move: (next: number) => {
        touched.current = true;
        setShare(next);
      },
      rest: (next: number) => {
        touched.current = true;
        const settled = Math.abs(next - SPLIT_MIDDLE) <= SPLIT_SNAP ? SPLIT_MIDDLE : next;
        setShare(settled);
        // Not being able to remember it is not worth interrupting anyone for.
        SecureStore.setItemAsync(SPLIT_KEY, String(settled)).catch(() => {});
      },
    }),
    [share],
  );
}

/**
 * The line between the two panes, with a grip to drag it by. It takes the room the panes used to keep clear on the
 * side where they meet. Two taps put it back in the middle.
 */
export function Divider({ share, rowWidth, onMove, onRest, line, grip, active }: { share: number; /** The width the two panes and this line share. */ rowWidth: number; onMove: (share: number) => void; onRest: (share: number) => void; line: string; grip: string; active: string }) {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ share, x: 0 });
  const tapped = useRef(0);
  const at = (e: GestureResponderEvent) => clampSplit(start.current.share + (rowWidth > 0 ? (e.nativeEvent.pageX - start.current.x) / rowWidth : 0), rowWidth);
  const percent = Math.round(share * 100);
  return (
    <View
      style={sd.handle}
      // A little past its own width on each side, so a finger lands on it.
      hitSlop={{ left: 8, right: 8 }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      // Keep the drag even when the finger strays over a pane that scrolls.
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        start.current = { share, x: e.nativeEvent.pageX };
        setDragging(true);
      }}
      onResponderMove={(e) => onMove(at(e))}
      onResponderRelease={(e) => {
        setDragging(false);
        if (Math.abs(e.nativeEvent.pageX - start.current.x) > 4) {
          onRest(at(e));
          return;
        }
        const now = Date.now();
        if (now - tapped.current < DOUBLE_TAP_MS) {
          tapped.current = 0;
          onRest(SPLIT_MIDDLE);
        } else tapped.current = now;
      }}
      onResponderTerminate={() => {
        setDragging(false);
        onRest(clampSplit(share, rowWidth));
      }}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Line between the two panes"
      accessibilityHint="Drag left or right to give one side more room. Double tap to put it back in the middle."
      accessibilityValue={{ text: `Left side ${percent} percent` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }, { name: 'activate' }]}
      onAccessibilityAction={(e: AccessibilityActionEvent) => {
        const name = e.nativeEvent.actionName;
        if (name === 'increment') onRest(clampSplit(share + SPLIT_STEP, rowWidth));
        if (name === 'decrement') onRest(clampSplit(share - SPLIT_STEP, rowWidth));
        if (name === 'activate') onRest(SPLIT_MIDDLE);
      }}
    >
      <View style={[sd.line, { backgroundColor: dragging ? active : line }, dragging && sd.lineOn]} />
      <View style={[sd.grip, { backgroundColor: dragging ? active : grip }, dragging && sd.gripOn]} />
    </View>
  );
}

const sd = StyleSheet.create({
  handle: { width: 2 * GUTTER, alignItems: 'center', justifyContent: 'center' },
  line: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth },
  lineOn: { width: 2 },
  grip: { width: 5, height: 44, borderRadius: 3 },
  gripOn: { height: 64 },
});
