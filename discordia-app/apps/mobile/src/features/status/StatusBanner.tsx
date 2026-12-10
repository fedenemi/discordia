import {
  usePlatformStatus,
  type PlatformSnapshot,
  type PlatformStatusReader,
} from '@discordia/shared';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp, LinearTransition } from 'react-native-reanimated';

import { Icon } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { useForeground } from '../../platform/useForeground';

const since = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

/** One-line summary for the collapsed banner. */
export function summarizeStatus(snapshot: PlatformSnapshot): string {
  const first = snapshot.incidents[0]?.title;
  const kind =
    snapshot.status === 'maintenance' ? 'Mantenimiento en curso' : 'Servicio degradado';
  const more = snapshot.active_count - 1;
  if (!first) return kind;
  return more > 0 ? `${kind}: ${first} (+${more} más)` : `${kind}: ${first}`;
}

function Incidents({ snapshot }: { snapshot: PlatformSnapshot }) {
  const { colors, radius, spacing, fontSize } = useTheme();
  const names = new Map(snapshot.services.map(service => [service.id, service.name]));
  return (
    <ScrollView style={{ maxHeight: 260 }} contentContainerStyle={{ gap: spacing.sm }}>
      {snapshot.incidents.map(incident => (
        <View
          key={incident.id}
          style={{
            gap: 2,
            padding: spacing.md,
            borderRadius: radius.md,
            backgroundColor: colors.surface1,
          }}>
          <Text style={{ color: colors.textStrong, fontWeight: '700' }}>
            {incident.title}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: fontSize('caption') }}>
            {incident.kind === 'maintenance' ? 'Mantenimiento' : 'Degradación'}
            {' · desde '}
            {since.format(new Date(incident.created_at))}
            {' · '}
            {incident.services.map(id => names.get(id) ?? id).join(', ')}
          </Text>
          <Text style={{ color: colors.text }}>{incident.description}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

/**
 * Staff-declared incidents, shown above the workspace while any is active. An
 * operational or unreadable status renders nothing: the banner never claims
 * that everything works, it only reports declared problems.
 */
export function StatusBanner({ reader }: { reader: PlatformStatusReader }) {
  const { colors, spacing } = useTheme();
  const status = usePlatformStatus(reader, useForeground());
  const [openFor, setOpenFor] = useState<string>();
  const snapshot = status.snapshot;
  if (!snapshot || snapshot.status === 'operational') return null;

  // Keyed by login so a different account never inherits an expanded panel.
  const open = openFor === status.sessionKey;
  const tone = snapshot.status === 'maintenance' ? colors.accent : colors.warning;
  return (
    <Animated.View
      entering={FadeInUp.springify()}
      exiting={FadeOutUp}
      layout={LinearTransition.springify().damping(30)}
      style={{
        gap: spacing.sm,
        padding: spacing.sm,
        backgroundColor: colors.surface2,
        borderBottomWidth: 2,
        borderBottomColor: tone,
      }}>
      <PressableScale
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpenFor(open ? undefined : status.sessionKey)}
        style={[styles.bar, { gap: spacing.sm }]}>
        <View style={[styles.dot, { backgroundColor: tone }]} />
        <Text numberOfLines={1} style={{ flex: 1, color: colors.textStrong }}>
          {summarizeStatus(snapshot)}
        </Text>
        <Icon name={open ? 'chevronUp' : 'chevron'} size={16} color={colors.textMuted} />
      </PressableScale>
      {open ? <Incidents snapshot={snapshot} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
