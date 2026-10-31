import {
  roleOrderReasonMessage,
  type ServerRole,
  type useRoleOrdering,
} from '@discordia/shared';
import { useEffect, useRef, type RefObject } from 'react';
import { AccessibilityInfo, findNodeHandle, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { rolesPanelStyles as styles } from './rolesPanel.styles';

type Ordering = ReturnType<typeof useRoleOrdering>;

export function RoleOrderFeedback({ ordering }: { ordering: Ordering }) {
  const message = ordering.reconciling
    ? 'Consultando el orden confirmado…'
    : ordering.busy
      ? 'Guardando el nuevo orden…'
      : (ordering.error?.message ?? ordering.status);
  useEffect(() => {
    if (message) AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  return message ? (
    <Text
      accessibilityLiveRegion={ordering.error ? 'assertive' : 'polite'}
      style={ordering.error ? styles.error : styles.status}>
      {message}
    </Text>
  ) : null;
}

export function RoleOrderControls({
  role,
  ordering,
  locked,
  roleFocusRef,
}: {
  role: ServerRole;
  ordering: Ordering;
  locked: boolean;
  roleFocusRef: RefObject<View | null>;
}) {
  const up = ordering.availability(role.id, 'up');
  const down = ordering.availability(role.id, 'down');
  const upRef = useRef<View>(null);
  const downRef = useRef<View>(null);
  const confirmRef = useRef<View>(null);
  const lastDirection = useRef<'up' | 'down'>('up');
  const upAvailable = Boolean(up.proposal);
  const downAvailable = Boolean(down.proposal);
  const intent = ordering.intent?.roleId === role.id ? ordering.intent : undefined;
  const focus = (target: View | null) => {
    const handle = findNodeHandle(target);
    if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
  };
  useEffect(() => {
    if (intent) focus(confirmRef.current);
  }, [intent]);
  useEffect(() => {
    if (ordering.settledRoleId !== role.id) return;
    const preferred = lastDirection.current === 'up' ? upRef.current : downRef.current;
    const alternative = lastDirection.current === 'up' ? downRef.current : upRef.current;
    const preferredAvailable =
      lastDirection.current === 'up' ? upAvailable : downAvailable;
    const alternativeAvailable =
      lastDirection.current === 'up' ? downAvailable : upAvailable;
    focus(
      !locked && preferredAvailable
        ? preferred
        : !locked && alternativeAvailable
          ? alternative
          : roleFocusRef.current,
    );
  }, [
    downAvailable,
    locked,
    ordering.settledRoleId,
    ordering.settledSequence,
    role.id,
    roleFocusRef,
    upAvailable,
  ]);

  const reason =
    roleOrderReasonMessage(
      up.reason !== 'edge' ? up.reason : down.reason !== 'edge' ? down.reason : undefined,
    ) ??
    (!up.proposal && !down.proposal
      ? 'No hay otro rol administrable en esa dirección.'
      : undefined);
  const disabled = locked || ordering.pending;
  return (
    <View accessibilityLabel={`Jerarquía de ${role.name}`} style={styles.orderSection}>
      <View style={styles.orderSummary}>
        <Text style={styles.hint}>Jerarquía {role.hierarchyPosition}</Text>
        {reason && <Text style={styles.hint}>{reason}</Text>}
      </View>
      {(up.proposal || down.proposal) && (
        <View style={styles.orderActions}>
          <Pressable
            ref={upRef}
            accessibilityRole="button"
            accessibilityLabel={`Mover ${role.name} hacia arriba`}
            accessibilityState={{ disabled: disabled || !up.proposal }}
            disabled={disabled || !up.proposal}
            style={({ pressed }) => [
              styles.orderButton,
              pressed && styles.pressed,
              (disabled || !up.proposal) && styles.disabled,
            ]}
            onPress={() => {
              lastDirection.current = 'up';
              ordering.request(role.id, 'up');
            }}>
            <Text style={styles.orderButtonText}>Mover arriba</Text>
          </Pressable>
          <Pressable
            ref={downRef}
            accessibilityRole="button"
            accessibilityLabel={`Mover ${role.name} hacia abajo`}
            accessibilityState={{ disabled: disabled || !down.proposal }}
            disabled={disabled || !down.proposal}
            style={({ pressed }) => [
              styles.orderButton,
              pressed && styles.pressed,
              (disabled || !down.proposal) && styles.disabled,
            ]}
            onPress={() => {
              lastDirection.current = 'down';
              ordering.request(role.id, 'down');
            }}>
            <Text style={styles.orderButtonText}>Mover abajo</Text>
          </Pressable>
        </View>
      )}
      {intent && (
        <View
          accessibilityRole="summary"
          accessibilityLabel={`Confirmar movimiento de ${role.name}`}
          style={styles.orderConfirmation}>
          <Text style={styles.text}>
            ¿Confirmás mover {role.name} {intent.destinationLabel}?
          </Text>
          <View style={styles.confirmationActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancelar movimiento"
              accessibilityState={{ disabled: ordering.busy }}
              disabled={ordering.busy}
              style={({ pressed }) => [
                styles.orderButton,
                pressed && styles.pressed,
                ordering.busy && styles.disabled,
              ]}
              onPress={ordering.cancel}>
              <Text style={styles.orderButtonText}>Cancelar movimiento</Text>
            </Pressable>
            <Pressable
              ref={confirmRef}
              accessibilityRole="button"
              accessibilityLabel="Confirmar movimiento"
              accessibilityState={{ disabled: ordering.busy }}
              disabled={ordering.busy}
              style={({ pressed }) => [
                styles.orderButton,
                styles.orderButtonPrimary,
                pressed && styles.pressed,
                ordering.busy && styles.disabled,
              ]}
              onPress={() => void ordering.confirm()}>
              <Text style={styles.orderButtonText}>
                {ordering.busy ? 'Moviendo rol…' : 'Confirmar movimiento'}
              </Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
