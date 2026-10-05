import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import {
  Keyboard,
  Platform,
  type LayoutChangeEvent,
  type ScrollView,
} from 'react-native';

type Positions = {
  destination: string;
  editingId?: string;
  listY: number;
  rows: Map<string, number>;
};

/** Row coordinates are relative to the list, whose offset includes history feedback. */
function revealEditor(scroll: RefObject<ScrollView | null>, positions: Positions) {
  const rowY = positions.rows.get(positions.editingId!);
  if (rowY === undefined) return;
  scroll.current?.scrollTo?.({
    y: Math.max(0, positions.listY + rowY - 12),
    animated: false,
  });
}

/**
 * Wait for keyboard avoidance/layout before scrolling. Read the current editor
 * inside the deferred callback so a queued composer scroll cannot steal an
 * editor opened meanwhile. Focus stays on the input that opened the keyboard.
 */
function useKeyboardScroll(
  scroll: RefObject<ScrollView | null>,
  positions: RefObject<Positions>,
  editingId: string | undefined,
  destination: string,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => clearTimeout(timer.current), []);
  const schedule = useCallback(
    (showLatest = false) => {
      cancel();
      timer.current = setTimeout(() => {
        if (positions.current.editingId) revealEditor(scroll, positions.current);
        else if (showLatest) scroll.current?.scrollToEnd?.({ animated: false });
      }, 0);
    },
    [cancel, positions, scroll],
  );
  useEffect(() => {
    if (editingId) schedule();
  }, [editingId, schedule]);
  useEffect(() => {
    const shown =
      Platform.OS === 'android'
        ? Keyboard.addListener('keyboardDidShow', () => schedule(true))
        : undefined;
    return () => {
      shown?.remove();
      cancel();
    };
  }, [cancel, destination, schedule]);
  return schedule;
}

/**
 * Preserve the selected row when its editor grows or the keyboard shrinks the
 * viewport, including editing while the keyboard is already open. Layout
 * observation remains separate from unread tracking and resets on navigation.
 */
export function useMessageKeyboard(
  destination: string,
  editingId: string | undefined,
  scroll: RefObject<ScrollView | null>,
) {
  const positions = useRef<Positions>({ destination, listY: 0, rows: new Map() });
  useLayoutEffect(() => {
    if (positions.current.destination !== destination)
      positions.current = { destination, listY: 0, rows: new Map() };
    positions.current.editingId = editingId;
  }, [destination, editingId]);
  const schedule = useKeyboardScroll(scroll, positions, editingId, destination);
  return {
    afterSend() {
      schedule(true);
    },
    onViewportLayout() {
      if (positions.current.editingId) schedule();
    },
    onListLayout(event: LayoutChangeEvent) {
      positions.current.listY = event.nativeEvent.layout.y;
      if (positions.current.editingId) schedule();
    },
    onMessageLayout(id: string, event: LayoutChangeEvent) {
      positions.current.rows.set(id, event.nativeEvent.layout.y);
      if (positions.current.editingId === id) schedule();
    },
  };
}
