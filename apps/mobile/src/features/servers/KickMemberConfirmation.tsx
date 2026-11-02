import type { useServerModeration } from '@discordia/shared';
import { Text, View } from 'react-native';
import { admin } from './AdministrationUI';
import { ServerButton } from './ServerControls';

type Kick = ReturnType<typeof useServerModeration>['kick'];

/** The workspace, rather than a mutable roster row, owns this confirmation.
 * A refresh can replace the row after reentry while an old command is unresolved;
 * the exact selected incarnation and its explicit retry must remain reachable.
 */
export function KickMemberConfirmation({ kick }: { kick: Kick }) {
  return (
    <View
      style={admin.divider}
      accessibilityLabel="Confirmar expulsión"
      accessibilityState={{ busy: kick.busy }}>
      <Text accessibilityRole="header" style={admin.title}>
        Confirmar expulsión
      </Text>
      <Text style={admin.body}>Vas a expulsar a {kick.selected?.displayName}.</Text>
      <Text style={admin.muted}>Cuenta: {kick.selected?.userId}</Text>
      <Text style={admin.body}>
        Perderá el acceso al servidor y sus canales. Podrá volver con otra invitación
        válida.
      </Text>
      {Boolean(kick.error) && (
        <Text accessibilityRole="alert" style={admin.error}>
          {kick.error}
        </Text>
      )}
      {kick.busy && (
        <Text accessibilityLiveRegion="polite" style={admin.body}>
          Expulsando miembro…
        </Text>
      )}
      <View style={admin.wrap}>
        {!kick.uncertain && (
          <ServerButton
            title="Cancelar expulsión"
            disabled={kick.busy}
            onPress={kick.cancel}
          />
        )}
        <ServerButton
          title={
            kick.busy
              ? 'Expulsando…'
              : kick.uncertain
                ? 'Reintentar esta expulsión'
                : 'Expulsar miembro'
          }
          destructive
          disabled={kick.busy}
          onPress={() => void kick.submit()}
        />
      </View>
    </View>
  );
}
