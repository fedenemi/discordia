import { ToastSurface } from '../../components/ui/ActionToast';
import {
  useActionToastResult,
  getActiveSession,
  ownershipTransferCandidates,
  useMemberRoleNames,
  useRetainedRoleManagementMembers,
  useRoleManagementMembers,
  useOwnershipTransfer,
  type MemberRolesAdapter,
  type OwnershipTransferDecision,
  type OwnershipTransfersAdapter,
  type ProfileNamesReader,
} from '@discordia/shared';

import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useState } from 'react';
import { styles } from './styles';

type Props = Readonly<{
  serverId: string;
  ownerMembershipId: string;
  adapter: OwnershipTransfersAdapter;
  membersAdapter: MemberRolesAdapter;
  profileNamesReader: ProfileNamesReader;
  refreshServer: () => Promise<void>;
  onClose: () => void;
}>;
type Confirmation =
  | Readonly<{ kind: 'propose' }>
  | Readonly<{ kind: 'decide'; decision: OwnershipTransferDecision }>
  | null;

/** Native presentation of the shared ownership state. Servers remains the
 * authority: roster observations only choose a membership to submit and never
 * make an unavailable member or cached name actionable.
 */
export function OwnershipTransferPanel({
  serverId,
  ownerMembershipId,
  adapter,
  membersAdapter,
  profileNamesReader,
  refreshServer,
  onClose,
}: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const roster = useRoleManagementMembers(serverId, membersAdapter);
  const members = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(serverId, members, profileNamesReader, membersAdapter);
  const transfer = useOwnershipTransfer(serverId, adapter, refreshServer);
  useActionToastResult(
    transfer.acknowledged,
    transfer.acknowledged?.status === 'pending'
      ? 'Solicitud de transferencia enviada.'
      : transfer.acknowledged?.status === 'accepted'
        ? 'Transferencia de propiedad aceptada.'
        : 'Transferencia de propiedad rechazada.',
  );
  const session = getActiveSession();
  const isOwner = members.some(
    member =>
      member.membershipId === ownerMembershipId &&
      member.userId === session?.identity.userId,
  );
  const isTarget =
    transfer.transfer?.status === 'pending' &&
    transfer.transfer.toUserId === session?.identity.userId;
  const candidates = ownershipTransferCandidates(ownerMembershipId, members);
  const selectedCandidate = candidates.some(member => member.membershipId === selected)
    ? selected
    : null;
  const action = () => {
    const next = confirmation;
    setConfirmation(null);
    if (!next) return;
    if (next.kind === 'propose' && selectedCandidate) {
      void transfer.propose(selectedCandidate);
    } else if (next.kind === 'decide') {
      void transfer.decide(next.decision);
    }
  };
  const button = (label: string, onPress: () => void, disabled = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal
      visible
      transparent
      animationType="slide"
      accessibilityViewIsModal
      onRequestClose={() => !transfer.busy && onClose()}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.modalBackdrop}>
        <ScrollView contentContainerStyle={styles.modalContent}>
          <Text accessibilityRole="header" style={styles.subtitle}>
            Transferencia de propiedad
          </Text>
          {button('Cerrar transferencia', onClose, transfer.busy)}
          <View accessibilityRole="summary" style={styles.invitationSection}>
            <Text style={styles.fieldLabel}>Propietario actual</Text>
            <Text selectable style={styles.text}>
              {ownerMembershipId}
            </Text>
          </View>
          {transfer.loading && (
            <Text accessibilityLiveRegion="polite" style={styles.text}>
              Cargando solicitud pendiente…
            </Text>
          )}
          {transfer.error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {transfer.error.message}
            </Text>
          )}
          {roster.error && (
            <View style={styles.invitationSection}>
              <Text accessibilityRole="alert" style={styles.error}>
                {roster.error.message}
              </Text>
              {button(
                'Reintentar miembros',
                () => void roster.refresh(),
                roster.loading || transfer.busy,
              )}
            </View>
          )}
          {transfer.uncertain && (
            <View style={styles.invitationSection}>
              <Text style={styles.text}>
                La última acción necesita reconciliación antes de continuar.
              </Text>
              {button(
                'Reintentar solicitud',
                () => void transfer.refresh(),
                transfer.busy,
              )}
              {button(
                'Reintentar acción',
                () => void transfer.retryUncertain(),
                transfer.busy,
              )}
            </View>
          )}
          {transfer.transfer?.status === 'pending' && (
            <View style={styles.invitationSection}>
              <Text style={styles.fieldLabel}>Solicitud pendiente</Text>
              <Text selectable style={styles.text}>
                {transfer.transfer.targetMembershipId}
              </Text>
              {isTarget && !transfer.uncertain && (
                <>
                  {button(
                    'Aceptar transferencia',
                    () => setConfirmation({ kind: 'decide', decision: 'accepted' }),
                    transfer.busy,
                  )}
                  {button(
                    'Rechazar transferencia',
                    () => setConfirmation({ kind: 'decide', decision: 'rejected' }),
                    transfer.busy,
                  )}
                </>
              )}
            </View>
          )}
          {isOwner && !transfer.transfer && !transfer.uncertain && (
            <View style={styles.invitationSection}>
              <Text style={styles.fieldLabel}>Elegí el nuevo propietario</Text>
              {candidates.map(member => {
                const name = names.names.get(member.membershipId);
                const chosen = selectedCandidate === member.membershipId;
                return (
                  <Pressable
                    key={member.membershipId}
                    accessibilityRole="radio"
                    accessibilityLabel={`${name?.status === 'resolved' ? name.displayName : 'Nombre no disponible'} ${member.membershipId}`}
                    accessibilityState={{ selected: chosen, disabled: transfer.busy }}
                    disabled={transfer.busy}
                    onPress={() => setSelected(member.membershipId)}
                    style={({ pressed }) => [
                      styles.kindOption,
                      chosen && styles.kindOptionSelected,
                      pressed && styles.pressed,
                      transfer.busy && styles.disabled,
                    ]}>
                    <View style={styles.kindCopy}>
                      <Text style={styles.kindTitle}>
                        {name?.status === 'resolved'
                          ? name.displayName
                          : 'Nombre no disponible'}
                      </Text>
                      <Text selectable style={styles.hint}>
                        {member.membershipId}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {roster.hasMore &&
                button(
                  'Cargar más miembros',
                  () => void roster.loadMore(),
                  roster.loadingMore || transfer.busy,
                )}
              {button(
                'Proponer transferencia',
                () => setConfirmation({ kind: 'propose' }),
                !selectedCandidate || roster.loading || transfer.busy,
              )}
            </View>
          )}
          {confirmation && (
            <View style={styles.revokeConfirmation}>
              <Text style={styles.fieldLabel}>Confirmá la acción</Text>
              <Text style={styles.text}>La solicitud será autorizada por Servers.</Text>
              {button('Cancelar', () => setConfirmation(null), transfer.busy)}
              {button(
                confirmation.kind === 'propose'
                  ? 'Confirmar propuesta'
                  : confirmation.decision === 'accepted'
                    ? 'Confirmar aceptación'
                    : 'Confirmar rechazo',
                action,
                transfer.busy,
              )}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <ToastSurface />
    </Modal>
  );
}
