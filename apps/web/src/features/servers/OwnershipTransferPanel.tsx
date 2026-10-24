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

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import './ownership-transfer.css';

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

/** Present the client side of one Servers-authorized transfer. The panel only
 * offers memberships returned by Servers and keeps UUID identity visible when
 * Users name enrichment is unavailable; it never treats its observations as
 * permission to mutate server ownership.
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
  const dialog = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const roster = useRoleManagementMembers(serverId, membersAdapter);
  const members = useRetainedRoleManagementMembers(roster);
  const names = useMemberRoleNames(
    serverId,
    members,
    profileNamesReader,
    membersAdapter,
  );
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
    (member) =>
      member.membershipId === ownerMembershipId &&
      member.userId === session?.identity.userId,
  );
  const isTarget =
    transfer.transfer?.status === 'pending' &&
    transfer.transfer.toUserId === session?.identity.userId;
  const candidates = ownershipTransferCandidates(ownerMembershipId, members);
  const selectedCandidate = candidates.some(
    (member) => member.membershipId === selected,
  )
    ? selected
    : null;

  useEffect(() => dialog.current?.focus(), []);
  useEffect(() => {
    if (transfer.transfer?.status !== 'pending') setConfirmation(null);
  }, [transfer.transfer?.status]);

  function execute() {
    const action = confirmation;
    setConfirmation(null);
    if (!action) return;
    if (action.kind === 'propose' && selectedCandidate) {
      void transfer.propose(selectedCandidate);
    }
    if (action.kind === 'decide') void transfer.decide(action.decision);
  }

  return (
    <div className="ownership-transfer__backdrop">
      <section
        ref={dialog}
        className="ownership-transfer__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ownership-transfer-title"
        tabIndex={-1}
        onKeyDown={(event) => trapDialog(event, transfer.busy, onClose)}
      >
        <header className="ownership-transfer__header">
          <h2 id="ownership-transfer-title">Transferencia de propiedad</h2>
          <button type="button" disabled={transfer.busy} onClick={onClose}>
            Cerrar transferencia
          </button>
        </header>
        <section
          role="group"
          aria-label="Propietario actual"
          className="ownership-transfer__section"
        >
          <h3>Propietario actual</h3>
          <p data-testid="ownership-identity">{ownerMembershipId}</p>
        </section>

        {transfer.loading && <p role="status">Cargando solicitud pendiente…</p>}
        {transfer.error && <p role="alert">{transfer.error.message}</p>}
        {roster.error && (
          <section className="ownership-transfer__notice">
            <p role="alert">{roster.error.message}</p>
            <button
              type="button"
              disabled={roster.loading || transfer.busy}
              onClick={() => void roster.refresh()}
            >
              Reintentar miembros
            </button>
          </section>
        )}
        {transfer.uncertain && (
          <section className="ownership-transfer__notice">
            <p>La última acción necesita reconciliación antes de continuar.</p>
            <button
              type="button"
              disabled={transfer.busy}
              onClick={() => void transfer.refresh()}
            >
              Actualizar solicitud
            </button>
            <button
              type="button"
              disabled={transfer.busy}
              onClick={() => void transfer.retryUncertain()}
            >
              Reintentar acción
            </button>
          </section>
        )}

        {transfer.transfer?.status === 'pending' && (
          <section className="ownership-transfer__section">
            <h3>Solicitud pendiente</h3>
            <p data-testid="ownership-identity">
              Destinatario: {transfer.transfer.targetMembershipId}
            </p>
            {isTarget && !transfer.uncertain && (
              <div className="ownership-transfer__actions">
                <button
                  type="button"
                  disabled={transfer.busy}
                  onClick={() =>
                    setConfirmation({ kind: 'decide', decision: 'accepted' })
                  }
                >
                  Aceptar transferencia
                </button>
                <button
                  type="button"
                  disabled={transfer.busy}
                  onClick={() =>
                    setConfirmation({ kind: 'decide', decision: 'rejected' })
                  }
                >
                  Rechazar transferencia
                </button>
              </div>
            )}
          </section>
        )}

        {isOwner && !transfer.transfer && !transfer.uncertain && (
          <section className="ownership-transfer__section">
            <h3>Elegí el nuevo propietario</h3>
            <div
              className="ownership-transfer__members"
              role="radiogroup"
              aria-label="Miembros actuales"
            >
              {candidates.map((member) => {
                const name = names.names.get(member.membershipId);
                return (
                  <label
                    key={member.membershipId}
                    className="ownership-transfer__member"
                  >
                    <input
                      type="radio"
                      name="ownership-target"
                      checked={selectedCandidate === member.membershipId}
                      onChange={() => setSelected(member.membershipId)}
                    />
                    <span>
                      {name?.status === 'resolved'
                        ? name.displayName
                        : 'Nombre no disponible'}
                    </span>
                    <small data-testid="ownership-identity">
                      {member.membershipId}
                    </small>
                  </label>
                );
              })}
            </div>
            {roster.hasMore && (
              <button
                type="button"
                disabled={roster.loadingMore || transfer.busy}
                onClick={() => void roster.loadMore()}
              >
                Cargar más miembros
              </button>
            )}
            <button
              type="button"
              disabled={!selectedCandidate || transfer.busy || roster.loading}
              onClick={() => setConfirmation({ kind: 'propose' })}
            >
              Proponer transferencia
            </button>
          </section>
        )}

        {confirmation && (
          <section className="ownership-transfer__confirmation">
            <h3>Confirmá la acción</h3>
            <p>
              Esta acción envía una solicitud a Servers para su autorización.
            </p>
            <button
              type="button"
              disabled={transfer.busy}
              onClick={() => setConfirmation(null)}
            >
              Cancelar
            </button>
            <button type="button" disabled={transfer.busy} onClick={execute}>
              {confirmation.kind === 'propose'
                ? 'Confirmar propuesta'
                : confirmation.decision === 'accepted'
                  ? 'Confirmar aceptación'
                  : 'Confirmar rechazo'}
            </button>
          </section>
        )}
      </section>
    </div>
  );
}

function trapDialog(
  event: KeyboardEvent<HTMLElement>,
  disabled: boolean,
  onClose: () => void,
) {
  if (event.key === 'Escape' && !disabled) {
    event.preventDefault();
    onClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled),input:not(:disabled),[tabindex="0"]',
  );
  const first = controls.item(0);
  const last = controls.item(controls.length - 1);
  if (!first || !last) return;
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  }
}
