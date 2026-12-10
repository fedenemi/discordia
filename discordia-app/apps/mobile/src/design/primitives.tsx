import { useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Switch,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import Animated, {
  ZoomIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { Text, TextInput } from './text';
import { haptic } from '../platform/haptics';
import { useTheme } from './theme';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressableScaleProps = PressableProps & {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * Touch feedback used by every tappable element: the target shrinks under the
 * finger and springs back. With reduced motion enabled the scale is skipped and
 * only the platform ripple remains. A long press, which always opens a sheet of
 * actions in this app, is confirmed with a light haptic.
 */
export function PressableScale({
  style,
  children,
  onPressIn,
  onPressOut,
  onLongPress,
  ...rest
}: PressableScaleProps) {
  const { motion } = useTheme();
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }],
  }));
  return (
    <AnimatedPressable
      {...rest}
      style={[style, animated]}
      onLongPress={
        onLongPress
          ? event => {
              haptic('tap');
              onLongPress(event);
            }
          : undefined
      }
      onPressIn={event => {
        if (!reduced) scale.set(withSpring(0.94, motion.spring.snappy));
        onPressIn?.(event);
      }}
      onPressOut={event => {
        scale.set(withSpring(1, motion.spring.bouncy));
        onPressOut?.(event);
      }}>
      {children}
    </AnimatedPressable>
  );
}

type ToggleRowProps = {
  label: string;
  detail?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
};

/** A labelled on/off setting in the app's colours. */
export function ToggleRow({ label, detail, value, disabled, onChange }: ToggleRowProps) {
  const { colors, spacing, fontSize } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.textStrong, fontWeight: '600' }}>{label}</Text>
        {detail ? (
          <Text style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
            {detail}
          </Text>
        ) : null}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.accent, false: colors.surface3 }}
        thumbColor={colors.textStrong}
      />
    </View>
  );
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'ghost' | 'danger';
  busy?: boolean;
  disabled?: boolean;
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  busy = false,
  disabled = false,
}: ButtonProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const primary = variant === 'primary';
  const inactive = busy || disabled;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: inactive }}
      disabled={inactive}
      onPress={onPress}
      style={[
        styles.button,
        {
          borderRadius: radius.md,
          paddingHorizontal: spacing.lg,
          backgroundColor: primary
            ? colors.accentStart
            : variant === 'danger'
              ? colors.danger
              : colors.surface3,
          opacity: inactive ? 0.6 : 1,
        },
      ]}>
      {busy ? <ActivityIndicator color={colors.onAccent} /> : null}
      <Text
        style={{
          color: variant === 'ghost' ? colors.text : colors.onAccent,
          fontSize: fontSize('body'),
          fontWeight: '700',
        }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** Inline text action: secondary navigation inside a form or panel. */
export function LinkText({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors, fontSize } = useTheme();
  return (
    <PressableScale accessibilityRole="button" onPress={onPress} hitSlop={8}>
      <Text
        style={{ color: colors.accent, fontSize: fontSize('body'), fontWeight: '700' }}>
        {label}
      </Text>
    </PressableScale>
  );
}

type FieldProps = TextInputProps & { label: string; error?: string };

/** Labelled input whose error stays beside the field and is announced. */
export function Field({ label, error, ...rest }: FieldProps) {
  const { colors, radius, spacing, fontSize } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text
        style={{
          color: colors.textMuted,
          fontSize: fontSize('caption'),
          fontWeight: '700',
          textTransform: 'uppercase',
        }}>
        {label}
      </Text>
      <TextInput
        {...rest}
        accessibilityLabel={label}
        placeholderTextColor={colors.textFaint}
        style={[
          styles.input,
          rest.multiline
            ? {
                height: undefined,
                minHeight: 88,
                paddingVertical: spacing.sm,
                textAlignVertical: 'top',
              }
            : null,
          {
            borderRadius: radius.md,
            borderColor: error ? colors.danger : colors.border,
            backgroundColor: colors.surface0,
            color: colors.textStrong,
            paddingHorizontal: spacing.md,
            fontSize: fontSize('body'),
          },
        ]}
      />
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.danger, fontSize: fontSize('caption') }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map(word => [...word][0] ?? '');
  return letters.join('').toLocaleUpperCase('es-AR') || '?';
}

/** Hue derived from the name so a missing image still looks intentional. */
function hueFor(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hash;
}

const PRESENCE_LABELS: Record<PresenceTone, string> = {
  online: 'En línea',
  idle: 'Ausente',
  do_not_disturb: 'No molestar',
  offline: 'Desconectado',
  unavailable: 'Estado no disponible',
};

export type PresenceTone =
  'online' | 'idle' | 'do_not_disturb' | 'offline' | 'unavailable';

/**
 * Presence marker on the corner of an avatar. It pops when the status changes;
 * "unavailable" (no confirmed reading) draws nothing, so a dropped connection
 * never shows a member as offline.
 */
function PresenceDot({ tone, size }: { tone: PresenceTone; size: number }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  if (tone === 'unavailable') return null;
  const fill = {
    online: colors.success,
    idle: colors.warning,
    do_not_disturb: colors.danger,
    offline: colors.textFaint,
  }[tone];
  const dot = Math.max(10, Math.round(size * 0.32));
  return (
    <Animated.View
      key={tone}
      entering={reduced ? undefined : ZoomIn.springify().damping(12)}
      accessibilityLabel={PRESENCE_LABELS[tone]}
      style={{
        position: 'absolute',
        right: -2,
        bottom: -2,
        width: dot,
        height: dot,
        borderRadius: dot / 2,
        borderWidth: 2,
        borderColor: colors.surface1,
        backgroundColor: fill,
      }}
    />
  );
}

type AvatarProps = {
  name: string;
  uri?: string | null;
  size?: number;
  /** Shown as a corner dot; omit where presence is not observed. */
  presence?: PresenceTone;
};

/** Squircle avatar with initials as the fallback and an optional presence dot. */
export function Avatar({ name, uri, size = 40, presence }: AvatarProps) {
  const [failedUri, setFailedUri] = useState<string>();
  const shape = { width: size, height: size, borderRadius: size * 0.34 };
  const showImage = Boolean(uri && failedUri !== uri);
  return (
    <View style={{ width: size, height: size }}>
      {showImage && uri ? (
        <Image source={{ uri }} style={shape} onError={() => setFailedUri(uri)} />
      ) : (
        <View
          style={[
            shape,
            styles.center,
            { backgroundColor: `hsl(${hueFor(name)}, 62%, 46%)` },
          ]}>
          <Text style={{ color: '#fff', fontWeight: '800', fontSize: size * 0.4 }}>
            {initials(name)}
          </Text>
        </View>
      )}
      {presence ? <PresenceDot tone={presence} size={size} /> : null}
    </View>
  );
}

/** Pulsing placeholder sized like the content it stands in for. */
export function Skeleton({
  width = '100%',
  height = 12,
}: {
  width?: ViewStyle['width'];
  height?: number;
}) {
  const { colors, radius } = useTheme();
  const reduced = useReducedMotion();
  const opacity = useSharedValue(0.5);
  useEffect(() => {
    if (reduced) return;
    opacity.set(withRepeat(withTiming(1, { duration: 700 }), -1, true));
  }, [opacity, reduced]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, borderRadius: radius.sm },
        { backgroundColor: colors.surface3 },
        animated,
      ]}
    />
  );
}

/** Mention marker; `count` 0 renders nothing. `glyph` replaces the number. */
export function Badge({ count, glyph }: { count: number; glyph?: string }) {
  const { colors, radius } = useTheme();
  if (count <= 0) return null;
  return (
    <View
      accessibilityLabel={count === 1 ? '1 mención' : `${count} menciones`}
      style={[
        styles.badge,
        { backgroundColor: colors.danger, borderRadius: radius.pill },
      ]}>
      <Text style={styles.badgeText}>{glyph ?? (count > 99 ? '99+' : count)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  input: { height: 44, borderWidth: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '800' },
});
