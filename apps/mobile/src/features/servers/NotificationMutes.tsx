import { useState } from 'react';
import { Switch, Text, View, Pressable } from 'react-native';
import { useNotificationMutes, type ServerDetail } from '@discordia/shared';

/** Native switches bind the same server-owned policy as Web; no device permission is needed. */
export function NotificationMutes({ server }: { server: ServerDetail }) {
  const state = useNotificationMutes(server.id);
  const [expanded, setExpanded] = useState(false);
  if (!state.available) return null;
  const policy = state.alertState!;
  const rows = muteRows(server, policy);
  return (
    <View style={{ paddingVertical: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={{ paddingVertical: 12 }}>
        <Text style={{ color: '#E9E8F2' }}>Notificaciones {expanded ? '⌃' : '⌄'}</Text>
      </Pressable>
      {expanded && (
        <>
          {rows.map(row => (
            <View
              key={row.id ?? 'server'}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ color: '#E9E8F2', flex: 1 }}>{row.label}</Text>
              <Switch
                accessibilityLabel={row.label}
                value={row.muted}
                disabled={state.pending}
                onValueChange={value => void state.setMuted(row.id, value)}
              />
            </View>
          ))}
          {policy.serverMuted && (
            <Text style={{ color: '#E9E8F2' }}>
              El servidor silenciado incluye todos sus canales.
            </Text>
          )}
          {state.pending && (
            <Text accessibilityLiveRegion="polite" style={{ color: '#E9E8F2' }}>
              Guardando…
            </Text>
          )}
          {!!state.error && (
            <Text accessibilityRole="alert" style={{ color: '#E9E8F2' }}>
              {state.error}
            </Text>
          )}
        </>
      )}
    </View>
  );
}

function muteRows(
  server: ServerDetail,
  policy: NonNullable<ReturnType<typeof useNotificationMutes>['alertState']>,
) {
  return [
    { id: undefined, label: 'Silenciar servidor', muted: policy.serverMuted },
    ...server.channels
      .filter(c => c.kind === 'text')
      .map(c => ({
        id: c.id,
        label: `Silenciar canal ${c.name}`,
        muted: policy.mutedChannelIds.includes(c.id),
      })),
  ];
}
