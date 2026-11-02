import type { useNamedRoleMembers } from '@discordia/shared';
import { Text, View } from 'react-native';
import { admin, MemberAvatar } from './AdministrationUI';
import { ServerButton } from './ServerControls';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

export function RoleMembers({
  state,
  disabled,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  roleName: string;
  disabled: boolean;
}) {
  const busy = state.loading || state.loadingMore || state.namesLoading;
  return (
    <View
      accessibilityLabel="Miembros del rol"
      accessibilityState={{ busy }}
      style={styles.section}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Miembros
      </Text>
      <RoleMemberFeedback state={state} />
      {state.members.length > 0 && (
        <View style={styles.memberList}>
          {state.members.map(member => (
            <View key={member.membershipId} style={admin.row}>
              <MemberAvatar name={member.displayName ?? '?'} />
              <Text style={styles.memberName}>
                {member.displayName ?? 'Nombre no disponible'}
                {member.customStatus ? (
                  <Text style={admin.muted}>
                    {'\n'}
                    {member.customStatus}
                  </Text>
                ) : null}
              </Text>
            </View>
          ))}
        </View>
      )}
      <RoleMemberActions state={state} disabled={disabled} />
    </View>
  );
}

function RoleMemberFeedback({
  state,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
}) {
  return (
    <>
      {state.loading && <RoleFeedback message="Cargando miembros…" status />}
      {state.stale && <RoleFeedback message="Miembros desactualizados." status />}
      {state.error && <RoleFeedback message={state.error.message} />}
      {state.namesLoading && <RoleFeedback message="Cargando nombres…" status />}
      {state.namesError && <RoleFeedback message={state.namesError} />}
      {state.loaded && state.members.length === 0 && !state.error && (
        <Text style={styles.empty}>Este rol no tiene miembros asignados</Text>
      )}
    </>
  );
}

function RoleMemberActions({
  state,
  disabled,
}: {
  state: ReturnType<typeof useNamedRoleMembers>;
  disabled: boolean;
}) {
  return (
    <View style={styles.actions}>
      {state.hasMore && (
        <ServerButton
          title={state.loadingMore ? 'Cargando más miembros…' : 'Cargar más miembros'}
          disabled={disabled || state.loading || state.loadingMore}
          onPress={() => state.loadMore()}
        />
      )}
      {state.namesError && (
        <ServerButton
          title="Reintentar nombres"
          disabled={disabled || state.namesLoading}
          onPress={() => void state.retryNames()}
        />
      )}
    </View>
  );
}

type RoleFeedbackProps = {
  message: string;
  status?: boolean;
};

function RoleFeedback({ message, status = false }: RoleFeedbackProps) {
  return (
    <Text
      accessibilityRole={status ? undefined : 'alert'}
      accessibilityLiveRegion={status ? 'polite' : 'assertive'}
      style={status ? styles.status : styles.error}>
      {message}
    </Text>
  );
}
