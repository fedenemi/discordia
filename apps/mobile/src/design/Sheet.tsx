import { useEffect, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { Icon, type IconName } from './icons';
import { PressableScale } from './primitives';
import { Text } from './text';
import { useTheme } from './theme';

const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 900;

/**
 * Vertical offset of the sheet: it rises with a spring when mounted, follows
 * the finger while the grabber is dragged down, and slides out before the
 * parent is told to close, so the sheet never disappears mid-screen.
 */
function useSheetMotion(height: number, onClose: () => void) {
  const { motion } = useTheme();
  const reduced = useReducedMotion();
  const offset = useSharedValue(height);

  useEffect(() => {
    offset.set(reduced ? 0 : withSpring(0, motion.spring.smooth));
  }, [motion, offset, reduced]);

  function dismiss() {
    offset.set(
      withTiming(height, { duration: reduced ? 0 : motion.duration.fast }, finished => {
        if (finished) scheduleOnRN(onClose);
      }),
    );
  }

  const drag = Gesture.Pan()
    .onUpdate(event => {
      offset.set(Math.max(0, event.translationY));
    })
    .onEnd(event => {
      if (event.translationY > DISMISS_DISTANCE || event.velocityY > DISMISS_VELOCITY) {
        offset.set(
          withTiming(height, { duration: motion.duration.fast }, finished => {
            if (finished) scheduleOnRN(onClose);
          }),
        );
      } else {
        offset.set(withSpring(0, motion.spring.snappy));
      }
    });

  return { offset, drag, dismiss };
}

type SheetBodyProps = {
  title: string;
  onClose: () => void;
  children: ReactNode;
};

/** Title and grabber; this strip is the drag handle of the sheet. */
function SheetHeader({ title }: { title: string }) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={[styles.header, { padding: spacing.md, gap: spacing.sm }]}>
      <View style={[styles.grabber, { backgroundColor: colors.border }]} />
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={{
          color: colors.textStrong,
          fontSize: fontSize('title'),
          fontWeight: '800',
        }}>
        {title}
      </Text>
    </View>
  );
}

function SheetBody({ title, onClose, children }: SheetBodyProps) {
  const { colors, radius, spacing } = useTheme();
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const { offset, drag, dismiss } = useSheetMotion(height, onClose);
  const panel = useAnimatedStyle(() => ({
    transform: [{ translateY: offset.get() }],
  }));
  const scrim = useAnimatedStyle(() => ({
    opacity: interpolate(offset.get(), [0, height], [0.6, 0], 'clamp'),
  }));
  return (
    <GestureHandlerRootView style={styles.fill}>
      <Animated.View style={[styles.scrim, scrim]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cerrar"
          style={styles.fill}
          onPress={dismiss}
        />
      </Animated.View>
      <KeyboardAvoidingView
        behavior="padding"
        style={styles.anchor}
        pointerEvents="box-none">
        <Animated.View
          accessibilityViewIsModal
          style={[
            {
              maxHeight: height * 0.86,
              backgroundColor: colors.surface2,
              borderTopLeftRadius: radius.lg * 1.5,
              borderTopRightRadius: radius.lg * 1.5,
              // The translucent modal reaches behind the system navigation bar.
              paddingBottom: spacing.xl + bottom,
            },
            panel,
          ]}>
          <GestureDetector gesture={drag}>
            <SheetHeader title={title} />
          </GestureDetector>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: spacing.md }}>
            {children}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </GestureHandlerRootView>
  );
}

type SheetProps = SheetBodyProps & { open: boolean };

/**
 * Bottom sheet: the touch counterpart of a desktop context menu or dialog. It
 * is a native modal so the Android back button closes it and screen readers
 * stay inside it. Dragging the header down, tapping the scrim or pressing back
 * all dismiss. The body mounts only while open, so hooks inside a sheet start
 * fresh each time it is shown.
 */
export function Sheet({ open, ...body }: SheetProps) {
  return (
    <Modal
      visible={open}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={body.onClose}>
      {open ? <SheetBody {...body} /> : null}
    </Modal>
  );
}

type SheetActionProps = {
  label: string;
  onPress: () => void;
  /** Icon shown before the label. */
  icon?: IconName;
  detail?: string;
  tone?: 'default' | 'danger';
  selected?: boolean;
  disabled?: boolean;
};

/** One tappable row of a sheet menu. */
export function SheetAction({
  label,
  onPress,
  icon,
  detail,
  tone = 'default',
  selected = false,
  disabled = false,
}: SheetActionProps) {
  const { colors, layout, radius, spacing } = useTheme();
  const color = tone === 'danger' ? colors.danger : colors.textStrong;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.action,
        {
          minHeight: layout.nativeRowHeight + spacing.xs,
          gap: spacing.md,
          paddingHorizontal: spacing.md,
          borderRadius: radius.md,
          backgroundColor: selected ? colors.surface3 : colors.surface1,
          opacity: disabled ? 0.5 : 1,
        },
      ]}>
      {icon ? <Icon name={icon} color={color} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, color, fontWeight: '600' }}>
        {label}
      </Text>
      {detail ? <Text style={{ color: colors.textMuted }}>{detail}</Text> : null}
      {selected ? <Icon name="check" size={18} color={colors.accent} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  anchor: { flex: 1, justifyContent: 'flex-end' },
  header: { alignItems: 'center' },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  action: { flexDirection: 'row', alignItems: 'center' },
});
