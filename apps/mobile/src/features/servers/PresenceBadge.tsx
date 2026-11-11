import { getPresencePresentation, type PresenceStatus } from '@discordia/shared';
import { StyleSheet, Text, View } from 'react-native';

const presencePalette = {
  online: {
    text: '#3BA55D',
    bg: 'rgba(59, 165, 93, 0.15)',
    border: 'rgba(59, 165, 93, 0.35)',
  },
  idle: {
    text: '#FAA81A',
    bg: 'rgba(250, 168, 26, 0.15)',
    border: 'rgba(250, 168, 26, 0.35)',
  },
  do_not_disturb: {
    text: '#ED4245',
    bg: 'rgba(237, 66, 69, 0.15)',
    border: 'rgba(237, 66, 69, 0.35)',
  },
  offline: {
    text: '#9B9CA7',
    bg: 'rgba(155, 156, 167, 0.15)',
    border: 'rgba(155, 156, 167, 0.35)',
  },
  unavailable: {
    text: '#7E808C',
    bg: 'rgba(126, 128, 140, 0.12)',
    border: 'rgba(126, 128, 140, 0.25)',
  },
};

export type PresenceBadgeProps = Readonly<{
  status?: PresenceStatus | null;
}>;

export function PresenceBadge({ status }: PresenceBadgeProps) {
  const presentation = getPresencePresentation(status);
  const palette = presencePalette[presentation.colorKey];

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`Estado: ${presentation.ariaLabel}`}
      style={[
        styles.badge,
        { backgroundColor: palette.bg, borderColor: palette.border },
      ]}>
      <Text style={[styles.symbol, { color: palette.text }]}>{presentation.symbol}</Text>
      <Text style={[styles.label, { color: palette.text }]}>{presentation.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 12,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  symbol: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700',
  },
  label: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
});
