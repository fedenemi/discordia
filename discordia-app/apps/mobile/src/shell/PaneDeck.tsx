import { useEffect, useMemo, type ReactNode } from 'react';
import { BackHandler, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '../design/theme';
import {
  clampOffset,
  deckLayout,
  settlePane,
  type DeckLayout,
  type Pane,
} from './paneMath';

type Control = { pane: Pane; onPaneChange: (pane: Pane) => void };

/** The hardware back button returns to the conversation before leaving. */
function useBackToCenter({ pane, onPaneChange }: Control) {
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (pane === 'center') return false;
      onPaneChange('center');
      return true;
    });
    return () => subscription.remove();
  }, [onPaneChange, pane]);
}

/**
 * Strip offset that follows the controlled `pane` with a spring and follows the
 * finger during a horizontal drag, reporting where the drag settles.
 */
function useDeckMotion(layout: DeckLayout, { pane, onPaneChange }: Control) {
  const { motion } = useTheme();
  const reduced = useReducedMotion();
  const offset = useSharedValue(layout.offsets[pane]);
  const start = useSharedValue(0);

  useEffect(() => {
    const target = layout.offsets[pane];
    offset.set(
      reduced
        ? withTiming(target, { duration: 0 })
        : withSpring(target, motion.spring.smooth),
    );
  }, [layout, motion, offset, pane, reduced]);

  const drag = Gesture.Pan()
    // Leave vertical scrolling to the lists inside each pane.
    .activeOffsetX([-14, 14])
    .failOffsetY([-12, 12])
    .onStart(() => {
      start.set(offset.get());
    })
    .onUpdate(event => {
      offset.set(clampOffset(start.get() - event.translationX, layout));
    })
    .onEnd(event => {
      const next = settlePane(offset.get(), event.velocityX, pane, layout);
      offset.set(withSpring(layout.offsets[next], motion.spring.smooth));
      if (next !== pane) scheduleOnRN(onPaneChange, next);
    });

  return { offset, drag };
}

type PaneDeckProps = Control & {
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
};

/**
 * The touch counterpart of the desktop columns: servers and channels live in a
 * left drawer, members in a right drawer, and the conversation sits between
 * them. A horizontal drag moves the whole strip under the finger and settles on
 * the nearest pane.
 *
 * `pane` is controlled by the parent so navigation (choosing a channel) can
 * close a drawer, while the drag reports where it settled through
 * `onPaneChange`.
 */
export function PaneDeck({ left, center, right, ...control }: PaneDeckProps) {
  const { width } = useWindowDimensions();
  const { colors, radius } = useTheme();
  const layout = useMemo(() => deckLayout(width), [width]);
  const { offset, drag } = useDeckMotion(layout, control);
  useBackToCenter(control);

  const strip = useAnimatedStyle(() => ({
    transform: [{ translateX: -offset.get() }],
  }));
  // The conversation recedes slightly while a drawer is open.
  const conversation = useAnimatedStyle(() => {
    const distance = Math.abs(offset.get() - layout.offsets.center);
    const progress = interpolate(distance, [0, layout.drawerWidth], [0, 1]);
    return {
      opacity: 1 - progress * 0.45,
      borderRadius: progress * radius.lg,
      transform: [{ scale: 1 - progress * 0.04 }],
    };
  });

  return (
    <GestureDetector gesture={drag}>
      <View style={[styles.viewport, { backgroundColor: colors.surface0 }]}>
        <Animated.View style={[styles.strip, strip]}>
          <View style={{ width: layout.drawerWidth }}>{left}</View>
          <Animated.View
            style={[
              styles.center,
              { width, backgroundColor: colors.surface2 },
              conversation,
            ]}>
            {center}
          </Animated.View>
          <View style={{ width: layout.drawerWidth }}>{right}</View>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  strip: { flex: 1, flexDirection: 'row' },
  center: { overflow: 'hidden' },
});
