import {
  getActiveSession,
  ownershipProposalConfirmationText,
  useOwnershipTransfer,
  useRoleManagementMembers,
  useServerDeletion,
  type OwnershipTransfer,
} from '@discordia/shared';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Button, Field, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import { createDeletionRecoveryStore } from './models';
import './general.css';

type Transfer = ReturnType<typeof useOwnershipTransfer>;

/** Display names for a set of users; ids stay as the fallback. */
export function useNames(
  userIds: readonly string[],
): ReadonlyMap<string, string> {
  const { profileNames } = useServices();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const key = [...new Set(userIds)].sort().join(',');
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    profileNames(key.split(','), controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setNames(result);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [key, profileNames]);
  return names;
}

type ProposeProps = AdminSectionProps & { transfer: Transfer; ownId?: string };

type Roster = ReturnType<typeof useRoleManagementMembers>;

type PickerProps = {
  roster: Roster;
  ownId?: string;
  value: string;
  onChange: (membershipId: string) => void;
};

/** Every member except yourself, by name when the profile is readable. */
function MemberPicker({ roster, ownId, value, onChange }: PickerProps) {
  const candidates = roster.members.filter((item) => item.userId !== ownId);
  const names = useNames(candidates.map((item) => item.userId));
  return (
    <label className="general-select">
      Nuevo propietario
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Elegí un miembro</option>
        {candidates.map((member) => (
          <option key={member.membershipId} value={member.membershipId}>
            {names.get(member.userId) ?? member.userId}
          </option>
        ))}
      </select>
    </label>
  );
}

type ConfirmationProps = {
  userId: string;
  serverName: string;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Second step of a proposal: both sides are named before anything is sent. */
function ProposalConfirmation(props: ConfirmationProps) {
  const { userId, serverName, onCancel, onConfirm } = props;
  const name = useNames([userId]).get(userId);
  return (
    <div className="general-notice" role="alert">
      {ownershipProposalConfirmationText(name, serverName)}
      <Button variant="ghost" onClick={onCancel}>
        Cancelar
      </Button>
      <Button variant="danger" onClick={onConfirm}>
        Confirmar propuesta
      </Button>
    </div>
  );
}

type ProposeActionsProps = {
  roster: Roster;
  busy: boolean;
  disabled: boolean;
};

function ProposeActions({ roster, busy, disabled }: ProposeActionsProps) {
  return (
    <div className="admin-toolbar">
      {roster.hasMore ? (
        <Button
          variant="ghost"
          busy={roster.loadingMore}
          onClick={() => void roster.loadMore()}
        >
          Cargar más miembros
        </Button>
      ) : null}
      <Button type="submit" variant="danger" busy={busy} disabled={disabled}>
        Proponer transferencia
      </Button>
    </div>
  );
}

/**
 * Choose the member who would receive the server. Submitting only asks for
 * confirmation; the proposal is sent from that second step, because Servers
 * offers no way to cancel it afterwards.
 */
function ProposeForm({ server, admin, transfer, ownId }: ProposeProps) {
  const roster = useRoleManagementMembers(server.id, admin.roles);
  const [target, setTarget] = useState('');
  // The membership being confirmed: another selection withdraws the question.
  const [confirming, setConfirming] = useState('');
  const chosen = roster.members.find((item) => item.membershipId === target);
  return (
    <form
      className="admin-stack"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        setConfirming(target);
      }}
    >
      <p className="admin-hint">
        La otra persona tiene que aceptar. Hasta entonces seguís siendo
        propietario.
      </p>
      <MemberPicker
        roster={roster}
        ownId={ownId}
        value={target}
        onChange={setTarget}
      />
      {roster.error ? (
        <p className="admin-error" role="alert">
          {roster.error.message}
        </p>
      ) : null}
      {chosen && confirming === target ? (
        <ProposalConfirmation
          userId={chosen.userId}
          serverName={server.name}
          onCancel={() => setConfirming('')}
          onConfirm={() => {
            setConfirming('');
            void transfer.propose(target);
          }}
        />
      ) : (
        <ProposeActions
          roster={roster}
          busy={transfer.busy}
          disabled={!target}
        />
      )}
    </form>
  );
}

type PendingProps = {
  pending: OwnershipTransfer;
  transfer: Transfer;
  ownId?: string;
};

/** A transfer waiting for an answer: the recipient decides, the owner waits. */
function PendingTransfer({ pending, transfer, ownId }: PendingProps) {
  const names = useNames([pending.fromUserId, pending.toUserId]);
  const name = (id: string) => names.get(id) ?? 'un miembro';
  if (pending.toUserId !== ownId) {
    return (
      <p className="general-notice" role="status">
        Hay una transferencia pendiente hacia {name(pending.toUserId)}. Tiene
        que aceptarla o rechazarla.
      </p>
    );
  }
  return (
    <div className="general-notice" role="alert">
      {name(pending.fromUserId)} quiere transferirte este servidor.
      <Button
        variant="ghost"
        busy={transfer.busy}
        onClick={() => void transfer.decide('rejected')}
      >
        Rechazar
      </Button>
      <Button
        busy={transfer.busy}
        onClick={() => void transfer.decide('accepted')}
      >
        Aceptar
      </Button>
    </div>
  );
}

/** Hand the server over to another member, or answer a transfer to you. */
export function OwnershipSection(props: AdminSectionProps) {
  const { onRefresh, server, admin } = props;
  const refreshServer = useMemo(
    () => async () => onRefresh(),
    // The hook treats this callback as identity; keep it stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const transfer = useOwnershipTransfer(
    server.id,
    admin.transfers,
    refreshServer,
  );
  const ownId = getActiveSession()?.identity.userId;
  const pending =
    transfer.transfer?.status === 'pending' ? transfer.transfer : null;

  if (transfer.loading) return <Skeleton width="50%" />;
  return (
    <div className="admin-stack">
      {transfer.acknowledged && transfer.acknowledged.status !== 'pending' ? (
        <p className="admin-hint" role="status">
          {transfer.acknowledged.status === 'accepted'
            ? 'Transferencia aceptada.'
            : 'Transferencia rechazada.'}
        </p>
      ) : null}
      {transfer.error ? (
        <p className="admin-error" role="alert">
          {transfer.error.message}{' '}
          <button
            type="button"
            className="auth__link"
            onClick={() => void transfer.refresh()}
          >
            Reintentar solicitud
          </button>
        </p>
      ) : null}
      {pending ? (
        <PendingTransfer pending={pending} transfer={transfer} ownId={ownId} />
      ) : (
        <ProposeForm {...props} transfer={transfer} ownId={ownId} />
      )}
    </div>
  );
}

type Deletion = ReturnType<typeof useServerDeletion>;

/** What to show once the deletion was sent, or could not be confirmed. */
function DeletionProgress({ deletion }: { deletion: Deletion }) {
  const text =
    deletion.phase === 'completed'
      ? 'El servidor fue eliminado.'
      : deletion.phase === 'accepted_pending'
        ? 'La eliminación está en curso.'
        : (deletion.error?.message ?? '');
  return (
    <div className="general-notice" role="status">
      {text}
      {deletion.phase === 'completed' ? null : (
        <Button
          variant="ghost"
          busy={deletion.checking}
          onClick={() => void deletion.checkStatus()}
        >
          Comprobar estado
        </Button>
      )}
    </div>
  );
}

/** Typed-name confirmation; shown only to the owner. */
function DeleteForm({ deletion, name }: { deletion: Deletion; name: string }) {
  return (
    <form
      className="admin-stack"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void deletion.confirm();
      }}
    >
      <p className="admin-hint">
        Se borran el servidor, sus canales y sus mensajes para todos. Esta
        acción no se puede deshacer.
      </p>
      <Field
        label={`Escribí ${deletion.serverName ?? name} para confirmar`}
        value={deletion.confirmation}
        autoComplete="off"
        onChange={(event) => deletion.editConfirmation(event.target.value)}
        error={
          deletion.phase === 'invalid_confirmation'
            ? deletion.error?.message
            : undefined
        }
      />
      <Button
        type="submit"
        variant="danger"
        busy={deletion.phase === 'submitting'}
      >
        Eliminar servidor
      </Button>
    </form>
  );
}

const SENT = ['accepted_pending', 'completed', 'outcome_uncertain'];

/**
 * Delete the server for everyone. Only the owner can, and only after typing the
 * server's current name. Once the request is accepted there is no undo; an
 * unconfirmed result is checked, never resent blindly.
 */
export function DeleteServerSection({ server, onClose }: AdminSectionProps) {
  const { servers } = useServices();
  const store = useMemo(() => createDeletionRecoveryStore(), []);
  const deletion = useServerDeletion(server.id, servers, store, onClose);
  const { open } = deletion;
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    // Ask once per mount. The shared owner cancels its read when the effect is
    // torn down (React StrictMode does that once in development), so a remount
    // asks again; `open` is read through a ref because its identity may change
    // on every render and must not retrigger the request.
    void openRef.current();
  }, []);

  if (SENT.includes(deletion.phase)) {
    return <DeletionProgress deletion={deletion} />;
  }
  if (deletion.phase === 'denied') {
    return (
      <p className="admin-error" role="alert">
        {deletion.error?.message}
      </p>
    );
  }
  if (deletion.phase !== 'closed' && deletion.phase !== 'loading') {
    return <DeleteForm deletion={deletion} name={server.name} />;
  }
  return deletion.error ? (
    <p className="admin-error" role="alert">
      {deletion.error.message}{' '}
      <button
        type="button"
        className="auth__link"
        onClick={() => void deletion.open()}
      >
        Reintentar
      </button>
    </p>
  ) : (
    <Skeleton width="50%" />
  );
}
