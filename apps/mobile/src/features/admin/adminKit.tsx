import type { ServerDetail } from '@discordia/shared';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { LinkText, PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';

/** What every administration section receives. */
export type AdminSectionProps = {
  detail: ServerDetail;
  /** Reloads the server's navigation after a change that affects it. */
  onNavigationChanged: () => void;
  /** Closes administration because the server is gone for this user. */
  onGone: () => void;
};

/** Uppercase caption that introduces a group of rows. */
export function Heading({ text }: { text: string }) {
  const { colors, fontSize } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: colors.textMuted,
        fontSize: fontSize('caption'),
        fontWeight: '700',
        textTransform: 'uppercase',
      }}>
      {text}
    </Text>
  );
}

export function Hint({ text }: { text: string }) {
  const { colors } = useTheme();
  return <Text style={{ color: colors.textMuted }}>{text}</Text>;
}

/** A failure with an optional retry, announced when it appears. */
export function Notice({ text, onRetry }: { text?: string; onRetry?: () => void }) {
  const { colors, spacing } = useTheme();
  if (!text) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
        {text}
      </Text>
      {onRetry ? <LinkText label="Reintentar" onPress={onRetry} /> : null}
    </View>
  );
}

type RowProps = {
  title: string;
  detail?: string;
  /** Position in its list, used to stagger the entrance. */
  index?: number;
  onPress?: () => void;
  children?: ReactNode;
};

/** Compact list row: a title, an optional second line and trailing actions. */
export function Row({ title, detail, index = 0, onPress, children }: RowProps) {
  const { colors, layout, radius, spacing, fontSize } = useTheme();
  const body = (
    <View
      style={[
        styles.row,
        {
          minHeight: layout.nativeRowHeight,
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.xs,
          borderRadius: radius.md,
          backgroundColor: colors.surface1,
        },
      ]}>
      <View style={styles.grow}>
        <Text numberOfLines={1} style={{ color: colors.textStrong, fontWeight: '600' }}>
          {title}
        </Text>
        {detail ? (
          <Text
            numberOfLines={2}
            style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 8) * 25).duration(160)}>
      {onPress ? (
        <PressableScale accessibilityRole="button" onPress={onPress}>
          {body}
        </PressableScale>
      ) : (
        body
      )}
    </Animated.View>
  );
}

type ChoiceProps<T extends string> = {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
};

/** Mutually exclusive choices shown side by side (wraps on narrow screens). */
export function Choice<T extends string>(props: ChoiceProps<T>) {
  const { colors, radius, spacing } = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      style={[styles.choice, { gap: spacing.xs }]}>
      {props.options.map(option => {
        const selected = option.value === props.value;
        return (
          <PressableScale
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled: props.disabled }}
            disabled={props.disabled}
            onPress={() => props.onChange(option.value)}
            style={{
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              borderRadius: radius.pill,
              backgroundColor: selected ? colors.accent : colors.surface3,
            }}>
            <Text
              style={{
                color: selected ? colors.onAccent : colors.text,
                fontWeight: '700',
              }}>
              {option.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  grow: { flex: 1, minWidth: 0 },
  choice: { flexDirection: 'row', flexWrap: 'wrap' },
});
