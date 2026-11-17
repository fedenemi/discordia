import { Switch, Text, View, Pressable } from 'react-native';
import { useNotificationMutes, type ServerDetail } from '@discordia/shared';

/** Native switches bind the same server-owned policy as Web; no device permission is needed. */
export function NotificationMutes({ server }: { server: ServerDetail }) {
  const state = useNotificationMutes(server.id);
  if (!state.available) return null;
  const policy = state.alertState!;
  const rows = muteRows(server, policy);
  return (
    <View style={{ paddingVertical: 8 }}>
      <Text style={{ color: '#E9E8F2', marginBottom: 12 }}>
        Activar un silencio pausa los avisos. Los indicadores sin leer se mantienen.
      </Text>
      <>
        {rows.map(row => (
          <View
            key={row.id ?? 'server'}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: '#E9E8F2', flex: 1 }}>
              {row.label} — {row.muted ? 'Activado' : 'Desactivado'}
            </Text>
            <Switch
              accessibilityLabel={row.label}
              value={row.muted}
              disabled={state.pending}
              onValueChange={value => void state.setMuted(row.id, value)}
            />
          </View>
        ))}
        {state.preferencesAvailable && (
          <PreferenceControls server={server} state={state} />
        )}
        <NotificationFeedback state={state} />
        {/* These settings arrive with the unread snapshot, which follows live
            invalidations; a manual read is offered only after a failure. */}
        {Boolean(state.error) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reintentar preferencias"
            disabled={state.pending}
            onPress={state.refresh}
            style={{ paddingVertical: 16 }}>
            <Text style={{ color: '#ABA8FF' }}>Reintentar preferencias</Text>
          </Pressable>
        )}
      </>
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

/** Native radio choices require no OS notification permission or extra native module. */
function PreferenceControls({
  server,
  state,
}: {
  server: ServerDetail;
  state: ReturnType<typeof useNotificationMutes>;
}) {
  const policy = state.alertState!.preferences!;
  const rows = [
    { id: undefined as string | undefined, label: 'Avisos del servidor' },
    ...server.channels
      .filter(c => c.kind === 'text')
      .map(c => ({ id: c.id, label: `Avisos del canal ${c.name}` })),
  ];
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: '#E9E8F2' }}>Qué actividad avisar</Text>
      {rows.map(row => (
        <PreferenceRow
          key={row.id ?? 'server'}
          label={row.label}
          inherit={!!row.id}
          value={row.id ? (policy.channels[row.id] ?? null) : policy.server}
          pending={state.pending}
          choose={mode => void state.setPreference(row.id, mode)}
        />
      ))}
      <Text style={{ color: '#E9E8F2' }}>
        Silenciar pausa todos los avisos. Los indicadores sin leer se mantienen.
      </Text>
    </View>
  );
}
type Choice = 'all' | 'mentions' | 'none' | null;
type ChoiceProps = {
  label: string;
  inherit: boolean;
  value: Choice;
  pending: boolean;
  choose: (mode: Choice) => void;
};
const modes: { mode: Choice; label: string }[] = [
  { mode: null, label: 'Usar opción del servidor' },
  { mode: 'all', label: 'Todos los mensajes' },
  { mode: 'mentions', label: 'Solo menciones' },
  { mode: 'none', label: 'Ninguno' },
];
function PreferenceRow({ label, inherit, value, pending, choose }: ChoiceProps) {
  const choices = inherit ? modes : modes.slice(1);
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 4 }}>
      <Text style={{ color: '#E9E8F2' }}>{label}</Text>
      {choices.map(choice => (
        <Pressable
          key={choice.mode ?? 'inherit'}
          accessibilityRole="radio"
          accessibilityLabel={`${label}: ${choice.label}`}
          accessibilityState={{ checked: value === choice.mode, disabled: pending }}
          disabled={pending}
          onPress={() => choose(choice.mode)}
          style={{
            minHeight: 48,
            padding: 10,
            borderWidth: 1,
            borderColor: value === choice.mode ? '#A78BFA' : '#65616F',
            borderRadius: 8,
          }}>
          <Text style={{ color: '#E9E8F2' }}>
            {value === choice.mode ? '● ' : '○ '}
            {choice.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Save and hard-mute feedback is shared by every control in this native panel. */
function NotificationFeedback({
  state,
}: {
  state: ReturnType<typeof useNotificationMutes>;
}) {
  return (
    <>
      {state.alertState!.serverMuted && (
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
  );
}
