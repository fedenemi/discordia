import {
  useActionToastResult,
  useDefaultRole,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';
import type React from 'react';

import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { mobileRolesAdapter } from '../../core/mobileRolesAdapter';
import { ServerButton } from './ServerControls';

type Props = Readonly<{ serverId: string; adapter?: RolesAdapter }>;
type RoleSetting = ReturnType<typeof useDefaultRole>;

const panelStyles = StyleSheet.create({
  panel: {
    gap: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: '#3F3D5C',
    borderRadius: 16,
    backgroundColor: theme.colors.surface,
  },
  title: { color: theme.colors.text, fontSize: 21, fontWeight: '700' },
  text: { color: theme.colors.muted, fontSize: 16, lineHeight: 24 },
  label: { color: theme.colors.text, fontSize: 16, fontWeight: '700' },
  feedback: { gap: 10 },
  error: {
    color: '#FFB5BE',
    fontSize: 15,
    lineHeight: 23,
    padding: 12,
    borderRadius: theme.radius.control,
    backgroundColor: '#39232D',
  },
  choices: { gap: 8 },
  choice: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
  },
  choiceSelected: { borderColor: '#ABA8FF', backgroundColor: theme.colors.brandSoft },
  choiceText: { color: theme.colors.text, fontSize: 16, lineHeight: 24 },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.55 },
  actions: { gap: 10 },
});

function roleLabel(role: ServerRole): string {
  return role.name + ' (posición ' + role.hierarchyPosition + ')';
}

function RoleCatalogStatus({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <>
      {state.loading && (
        <View accessibilityLiveRegion="polite">
          <ActivityIndicator color="#ABA8FF" />
          <Text style={panelStyles.text}>Cargando roles…</Text>
        </View>
      )}
      {state.loaded && state.roles.length === 0 && (
        <Text style={panelStyles.text}>No hay roles en las páginas cargadas.</Text>
      )}
      {/* Loaded pages are bounded, independent reads. Without one marker,
          the UI cannot conclude that no role is default. */}
      {state.loaded && state.defaultStatus === 'unresolved' && (
        <Text style={panelStyles.text}>
          No se pudo establecer el rol predeterminado actual con las páginas cargadas.
          Puede aparecer en otra página.
        </Text>
      )}
    </>
  );
}

function RoleDefaultStatus({ state }: { state: RoleSetting }): React.JSX.Element {
  useActionToastResult(
    state.selectedDefault,
    state.selectedDefault
      ? `Cambio confirmado: ${roleLabel(state.selectedDefault)}.`
      : '',
  );
  return (
    <>
      {state.defaultStatus === 'confirmed' && state.defaultRole ? (
        <Text accessibilityLiveRegion="polite" style={panelStyles.text}>
          Rol predeterminado actual: {roleLabel(state.defaultRole)}.
        </Text>
      ) : null}
      {/* The PUT response acknowledges the selection. Only its follow-up
          catalog read can identify the marker shown as current. */}
    </>
  );
}

function RoleUncertaintyStatus({
  state,
}: {
  state: RoleSetting;
}): React.JSX.Element | null {
  if (!state.uncertain) return null;
  return (
    <Text style={panelStyles.text}>
      El cambio puede haberse aplicado. Actualizá los roles para reconciliarlo; el
      guardado queda bloqueado hasta confirmar una lectura.
    </Text>
  );
}

function RoleErrorFeedback({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <>
      {state.catalogError ? (
        <Text accessibilityRole="alert" style={panelStyles.error}>
          {state.catalogError.message}
        </Text>
      ) : null}
      {state.selectionError ? (
        <Text accessibilityRole="alert" style={panelStyles.error}>
          {state.selectionError}
        </Text>
      ) : null}
      {state.error ? (
        <Text accessibilityRole="alert" style={panelStyles.error}>
          {state.error.message}
        </Text>
      ) : null}
      {state.refreshError ? (
        <Text accessibilityRole="alert" style={panelStyles.error}>
          {state.refreshError.message}
        </Text>
      ) : null}
    </>
  );
}

function RoleFeedback({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <View style={panelStyles.feedback}>
      <RoleCatalogStatus state={state} />
      <RoleDefaultStatus state={state} />
      <RoleUncertaintyStatus state={state} />
      <RoleErrorFeedback state={state} />
    </View>
  );
}

function RoleChoices({ state }: { state: RoleSetting }): React.JSX.Element {
  return (
    <View style={panelStyles.choices}>
      {state.roles.map(role => {
        const checked = role.id === state.selectedRoleId;
        const label = roleLabel(role);
        return (
          <Pressable
            key={role.id}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked, disabled: state.busy }}
            disabled={state.busy}
            onPress={() => state.setSelectedRoleId(role.id)}
            style={({ pressed }) => [
              panelStyles.choice,
              checked && panelStyles.choiceSelected,
              pressed && panelStyles.pressed,
              state.busy && panelStyles.disabled,
            ]}>
            <Text style={panelStyles.choiceText}>
              {checked ? '◉ ' : '○ '}
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function RoleActions({ state }: { state: RoleSetting }): React.JSX.Element {
  const hasCandidate = state.roles.some(role => role.id === state.selectedRoleId);
  const reading = state.loading || state.loadingMore;
  // Explicit recovery retries only a catalog read; it never resends the PUT.
  const cannotSave =
    !hasCandidate ||
    state.busy ||
    state.uncertain ||
    reading ||
    Boolean(state.catalogError || state.refreshError);
  return (
    <View style={panelStyles.actions}>
      <ServerButton
        title="Guardar rol predeterminado"
        primary
        disabled={cannotSave}
        onPress={() => void state.submit()}
      />
      {(state.catalogError || state.refreshError || state.error || state.uncertain) && (
        <ServerButton
          title="Reintentar roles"
          disabled={reading || state.busy}
          onPress={() => void state.refresh()}
        />
      )}
      {state.hasMore && (
        <ServerButton
          title="Cargar más roles"
          disabled={reading || state.busy}
          onPress={() => void state.loadMore()}
        />
      )}
      {state.busy && <Text accessibilityLiveRegion="polite">Guardando selección…</Text>}
    </View>
  );
}

export function DefaultRolePanel({
  serverId,
  adapter = mobileRolesAdapter,
}: Props): React.JSX.Element {
  const state = useDefaultRole(serverId, adapter);
  return (
    <View style={panelStyles.panel}>
      <Text accessibilityRole="header" style={panelStyles.title}>
        Rol predeterminado
      </Text>
      <Text style={panelStyles.text}>
        El rol elegido aplica a futuros ingresos y no reasigna ni cambia los miembros
        existentes.
      </Text>
      <Text style={panelStyles.text}>
        El catálogo muestra las últimas lecturas; cada página puede reflejar cambios
        ocurridos entre consultas.
      </Text>
      <RoleFeedback state={state} />
      <Text style={panelStyles.label}>Rol para futuros ingresos</Text>
      <RoleChoices state={state} />
      <RoleActions state={state} />
    </View>
  );
}
