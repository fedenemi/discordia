import {
  useOwnServerRoles,
  type MembershipAdapter,
  type MemberRolesAdapter,
  type RolesAdapter,
} from '@discordia/shared';
import { Text, View, Pressable, StyleSheet } from 'react-native';
import { theme } from '../../components/ui/theme';

export function OwnServerRoles({
  serverId,
  membership,
  adapter,
}: {
  serverId: string;
  membership: MembershipAdapter;
  adapter: RolesAdapter & MemberRolesAdapter;
}) {
  const state = useOwnServerRoles(serverId, membership, adapter);
  return (
    <View style={styles.panel} accessibilityLabel="Tus roles en este servidor">
      <Text style={styles.text} accessibilityRole="header">
        Tus roles
      </Text>
      {state.isOwner && <Text style={styles.text}>Propietario del servidor</Text>}
      {state.loading && (
        <Text style={styles.text} accessibilityLiveRegion="polite">
          Consultando tus roles…
        </Text>
      )}
      {state.error && (
        <Text style={styles.text} accessibilityRole="alert">
          {state.error}
        </Text>
      )}
      {state.complete &&
        (state.roles.length ? (
          state.roles.map(role => (
            <Text style={styles.text} key={role.id}>
              {role.name}
            </Text>
          ))
        ) : (
          <Text style={styles.text}>No tenés roles asignados.</Text>
        ))}
      {Boolean(state.error) && (
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={state.retry}
          disabled={state.loading}>
          <Text style={styles.text}>Reintentar mis roles</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 8,
    padding: 16,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.control,
  },
  text: { color: theme.colors.text },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    padding: 8,
    backgroundColor: theme.colors.raised,
    borderRadius: theme.radius.control,
  },
});
