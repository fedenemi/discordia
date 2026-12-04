import {
  getActiveSession,
  ownershipProposalConfirmationText,
  useOwnershipTransfer,
  useRoleManagementMembers,
  useServerDeletion,
  type OwnershipTransfer,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';

import { Button, Field, ToggleRow } from '../../design/primitives';
import { deletionRecoveryStore } from '../../platform/deletionRecovery';
import {
  ownershipTransfersAdapter,
  readProfileNames,
  rolesAdapter,
  serversAdapter,
} from '../../platform/services';
import { Heading, Hint, Notice, type AdminSectionProps } from './adminKit';

type Transfer = ReturnType<typeof useOwnershipTransfer>;

/** Display names for a set of users; a missing name falls back at the caller. */
export function useNames(userIds: readonly string[]): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const key = [...new Set(userIds)].sort().join(',');
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    readProfileNames(key.split(','), controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setNames(result);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [key]);
  return names;
}

type ConfirmationProps = { text: string; onCancel: () => void; onConfirm: () => void };

/** Second step of a proposal: both sides are named before anything is sent. */
function ProposalConfirmation({ text, onCancel, onConfirm }: ConfirmationProps) {
  return (
    <>
      <Hint text={text} />
      <Button variant="danger" label="Confirmar propuesta" onPress={onConfirm} />
      <Button variant="ghost" label="Cancelar" onPress={onCancel} />
    </>
  );
}

type ProposeProps = {
  serverId: string;
  serverName: string;
  transfer: Transfer;
  ownId?: string;
};

/**
 * Choose the member who would receive the server; they must accept. The first
 * button only asks for confirmation: the proposal is sent from the second
 * step, because Servers offers no way to cancel it afterwards.
 */
function ProposeTransfer({ serverId, serverName, transfer, ownId }: ProposeProps) {
  const roster = useRoleManagementMembers(serverId, rolesAdapter);
  const [target, setTarget] = useState<string>();
  // The membership being confirmed: another selection withdraws the question.
  const [confirming, setConfirming] = useState<string>();
  const candidates = roster.members.filter(item => item.userId !== ownId);
  const names = useNames(candidates.map(item => item.userId));
  const chosen = candidates.find(item => item.membershipId === target);
  return (
    <>
      <Hint text="La otra persona tiene que aceptar. Hasta entonces seguís siendo propietario." />
      {candidates.map(member => (
        <ToggleRow
          key={member.membershipId}
          label={names.get(member.userId) ?? 'Miembro'}
          value={target === member.membershipId}
          disabled={transfer.busy}
          onChange={on => setTarget(on ? member.membershipId : undefined)}
        />
      ))}
      <Notice text={roster.error?.message} onRetry={() => void roster.refresh()} />
      {roster.hasMore ? (
        <Button
          variant="ghost"
          label="Cargar más miembros"
          busy={roster.loading}
          onPress={() => void roster.loadMore()}
        />
      ) : null}
      {chosen && confirming === chosen.membershipId ? (
        <ProposalConfirmation
          text={ownershipProposalConfirmationText(names.get(chosen.userId), serverName)}
          onCancel={() => setConfirming(undefined)}
          onConfirm={() => {
            setConfirming(undefined);
            void transfer.propose(chosen.membershipId);
          }}
        />
      ) : (
        <Button
          variant="danger"
          label="Proponer transferencia"
          busy={transfer.busy}
          disabled={!chosen}
          onPress={() => setConfirming(target)}
        />
      )}
    </>
  );
}

type PendingProps = { pending: OwnershipTransfer; transfer: Transfer; ownId?: string };

/** A transfer waiting for an answer: the recipient decides, the owner waits. */
function PendingTransfer({ pending, transfer, ownId }: PendingProps) {
  const names = useNames([pending.fromUserId, pending.toUserId]);
  const name = (id: string) => names.get(id) ?? 'un miembro';
  if (pending.toUserId !== ownId) {
    return (
      <Hint
        text={`Hay una transferencia pendiente hacia ${name(pending.toUserId)}. Tiene que aceptarla o rechazarla.`}
      />
    );
  }
  return (
    <>
      <Hint text={`${name(pending.fromUserId)} quiere transferirte este servidor.`} />
      <Button
        label="Aceptar"
        busy={transfer.busy}
        onPress={() => void transfer.decide('accepted')}
      />
      <Button
        variant="ghost"
        label="Rechazar"
        disabled={transfer.busy}
        onPress={() => void transfer.decide('rejected')}
      />
    </>
  );
}

type OwnershipProps = Pick<AdminSectionProps, 'detail' | 'onNavigationChanged'>;

/** Hand the server over to another member, or answer a transfer to you. */
function Ownership({ detail, onNavigationChanged }: OwnershipProps) {
  // The shared hook treats this callback as identity, so it must stay stable
  // while the parent re-renders; the ref always calls the latest handler.
  const latest = useRef(onNavigationChanged);
  useEffect(() => {
    latest.current = onNavigationChanged;
  }, [onNavigationChanged]);
  const [refreshServer] = useState(() => async () => latest.current());
  const transfer = useOwnershipTransfer(
    detail.id,
    ownershipTransfersAdapter,
    refreshServer,
  );
  const ownId = getActiveSession()?.identity.userId;
  const pending = transfer.transfer?.status === 'pending' ? transfer.transfer : null;
  const settled = transfer.acknowledged?.status;
  if (transfer.loading) return <Hint text="Cargando…" />;
  return (
    <>
      {settled === 'accepted' ? <Hint text="Transferencia aceptada." /> : null}
      {settled === 'rejected' ? <Hint text="Transferencia rechazada." /> : null}
      <Notice text={transfer.error?.message} onRetry={() => void transfer.refresh()} />
      {transfer.uncertain ? (
        <Button
          variant="ghost"
          label="Comprobar resultado"
          onPress={() => void transfer.retryUncertain()}
        />
      ) : null}
      {pending ? (
        <PendingTransfer pending={pending} transfer={transfer} ownId={ownId} />
      ) : (
        <ProposeTransfer
          serverId={detail.id}
          serverName={detail.name}
          transfer={transfer}
          ownId={ownId}
        />
      )}
    </>
  );
}

type Deletion = ReturnType<typeof useServerDeletion>;

/** What to show once the deletion was sent, or could not be confirmed. */
function DeletionProgress({
  deletion,
  onGone,
}: {
  deletion: Deletion;
  onGone: () => void;
}) {
  const done = deletion.phase === 'completed';
  const text = done
    ? 'El servidor fue eliminado.'
    : deletion.phase === 'accepted_pending'
      ? 'La eliminación está en curso.'
      : (deletion.error?.message ?? '');
  return (
    <>
      <Hint text={text} />
      {done ? null : (
        <Button
          variant="ghost"
          label="Comprobar estado"
          busy={deletion.checking}
          onPress={() => void deletion.checkStatus()}
        />
      )}
      {deletion.phase === 'outcome_uncertain' ? null : (
        <Button label="Volver a mis servidores" onPress={onGone} />
      )}
    </>
  );
}

/** Typed-name confirmation; the shared owner compares it with the current name. */
function DeleteForm({ deletion, name }: { deletion: Deletion; name: string }) {
  const invalid = deletion.phase === 'invalid_confirmation';
  return (
    <>
      <Hint text="Se borran el servidor, sus canales y sus mensajes para todos. Esta acción no se puede deshacer." />
      <Field
        label={`Escribí ${deletion.serverName ?? name} para confirmar`}
        value={deletion.confirmation}
        onChangeText={deletion.editConfirmation}
        autoCapitalize="none"
        autoCorrect={false}
        error={invalid ? deletion.error?.message : undefined}
      />
      <Notice text={invalid ? undefined : deletion.error?.message} />
      <Button
        variant="danger"
        label="Eliminar servidor"
        busy={deletion.phase === 'submitting'}
        onPress={() => void deletion.confirm()}
      />
    </>
  );
}

const SENT = ['accepted_pending', 'completed', 'outcome_uncertain'];

/**
 * Delete the server for everyone. Only the owner can, and only after typing the
 * server's current name. Once the request is accepted there is no undo; an
 * unconfirmed result is checked, never resent blindly. The screen stays on the
 * result until the user leaves, so the outcome is read before the list returns.
 */
function DeleteServer({ detail, onGone }: Pick<AdminSectionProps, 'detail' | 'onGone'>) {
  const deletion = useServerDeletion(
    detail.id,
    serversAdapter,
    deletionRecoveryStore,
    () => undefined,
  );
  const { open } = deletion;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void open();
  }, [open]);
  if (SENT.includes(deletion.phase)) {
    return <DeletionProgress deletion={deletion} onGone={onGone} />;
  }
  if (deletion.phase === 'denied') return <Notice text={deletion.error?.message} />;
  if (deletion.phase !== 'closed' && deletion.phase !== 'loading') {
    return <DeleteForm deletion={deletion} name={detail.name} />;
  }
  return deletion.error ? (
    <Notice text={deletion.error.message} onRetry={() => void deletion.open()} />
  ) : (
    <Hint text="Cargando…" />
  );
}

/** Irreversible owner actions, kept apart from everyday settings. */
export function DangerSection({
  detail,
  onNavigationChanged,
  onGone,
}: AdminSectionProps) {
  return (
    <>
      <Heading text="Transferir propiedad" />
      <Ownership detail={detail} onNavigationChanged={onNavigationChanged} />
      <Heading text="Eliminar servidor" />
      <DeleteServer detail={detail} onGone={onGone} />
    </>
  );
}
