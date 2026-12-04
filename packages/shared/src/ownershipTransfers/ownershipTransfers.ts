import type { ServerMemberRef } from '../roles/memberRoles';

export type OwnershipTransferStatus =
  'pending' | 'accepted' | 'rejected' | 'cancelled';

/** An audit row owned by Servers. Membership identity is retained because a
 * user who leaves and rejoins receives a different membership incarnation.
 */
export type OwnershipTransfer = Readonly<{
  id: string;
  serverId: string;
  fromUserId: string;
  toUserId: string;
  targetMembershipId: string;
  status: OwnershipTransferStatus;
  createdAt: string;
  resolvedAt: string | null;
}>;

export type OwnershipTransferDecision = 'accepted' | 'rejected';

export type OwnershipTransferErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'unavailable'
  | 'pending_conflict'
  | 'invalid_input'
  | 'already_resolved'
  | 'not_actionable'
  | 'service_unavailable'
  | 'uncertain';

export class OwnershipTransferError extends Error {
  constructor(public readonly code: OwnershipTransferErrorCode) {
    super(messageFor(code));
    this.name = 'OwnershipTransferError';
  }
}

function messageFor(code: OwnershipTransferErrorCode): string {
  const messages: Record<OwnershipTransferErrorCode, string> = {
    session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
    forbidden: 'Ya no tenés permiso para transferir este servidor.',
    unavailable: 'La solicitud ya no está disponible.',
    pending_conflict: 'Ya hay una transferencia pendiente para este servidor.',
    invalid_input: 'Revisá el miembro seleccionado e intentá nuevamente.',
    already_resolved: 'La solicitud ya fue respondida. Actualizá el servidor.',
    not_actionable: 'La solicitud ya no se puede responder.',
    service_unavailable: 'No pudimos consultar la transferencia ahora.',
    uncertain:
      'No pudimos confirmar el resultado. Actualizá antes de intentar nuevamente.',
  };
  return messages[code];
}

export type OwnershipTransfersAdapter = Readonly<{
  pending(
    serverId: string,
    signal: AbortSignal,
  ): Promise<OwnershipTransfer | null>;
  propose(
    serverId: string,
    targetMembershipId: string,
    signal: AbortSignal,
  ): Promise<OwnershipTransfer>;
  resolve(
    serverId: string,
    transferId: string,
    decision: OwnershipTransferDecision,
    signal: AbortSignal,
  ): Promise<OwnershipTransfer>;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isOwnershipTransferStatus(
  value: unknown,
): value is OwnershipTransferStatus {
  return (
    value === 'pending' ||
    value === 'accepted' ||
    value === 'rejected' ||
    value === 'cancelled'
  );
}

/** Validate the audit shape before UI state observes it. Servers owns the
 * authorization decision; this parser only prevents a malformed Gateway reply
 * from making a membership or resolution look trustworthy.
 */
export function parseOwnershipTransfer(value: unknown): OwnershipTransfer {
  if (!isRecord(value)) {
    throw new OwnershipTransferError('service_unavailable');
  }
  const {
    id,
    server_id: serverId,
    from_user_id: fromUserId,
    to_user_id: toUserId,
    target_membership_id: targetMembershipId,
    status,
    created_at: createdAt,
    resolved_at: resolvedAt,
  } = value;
  if (
    !isUuid(id) ||
    !isUuid(serverId) ||
    !isUuid(fromUserId) ||
    !isUuid(toUserId) ||
    !isUuid(targetMembershipId) ||
    !isOwnershipTransferStatus(status) ||
    !isTimestamp(createdAt) ||
    (resolvedAt !== null && !isTimestamp(resolvedAt))
  ) {
    throw new OwnershipTransferError('service_unavailable');
  }
  if ((status === 'pending') !== (resolvedAt === null)) {
    throw new OwnershipTransferError('service_unavailable');
  }
  return {
    id,
    serverId,
    fromUserId,
    toUserId,
    targetMembershipId,
    status,
    createdAt,
    resolvedAt,
  };
}

/** What the recipient reads about one offer. A name the client could not read
 * falls back to neutral wording instead of showing an identifier.
 */
export function ownershipOfferText(proposer?: string, server?: string): string {
  const offered = server ? `el servidor ${server}` : 'un servidor';
  return `${proposer ?? 'Un miembro'} quiere transferirte ${offered}.`;
}

/** Acknowledgement shown to the recipient after Servers confirms the answer. */
export function ownershipOfferAnswerText(
  decision: OwnershipTransferDecision,
  server?: string,
): string {
  if (decision === 'accepted')
    return `Ahora sos propietario de ${server ?? 'ese servidor'}.`;
  return `Rechazaste la propiedad de ${server ?? 'ese servidor'}.`;
}

/** What the owner confirms before a proposal is sent. It states the two facts
 * that cannot be undone from the client: Servers offers no cancellation of a
 * pending proposal, and acceptance removes the proposer's ownership.
 */
export function ownershipProposalConfirmationText(
  target: string | undefined,
  server: string,
): string {
  return `Vas a proponerle a ${target ?? 'este miembro'} que sea propietario de ${server}. No podés cancelar la propuesta y, si la acepta, dejás de ser propietario.`;
}

/** Keep only memberships observed in the current Servers roster. A display
 * name, role, or user UUID cannot replace this incarnation-level identity.
 */
export function ownershipTransferCandidates(
  ownerMembershipId: string,
  members: readonly ServerMemberRef[],
): readonly ServerMemberRef[] {
  return members.filter((member) => member.membershipId !== ownerMembershipId);
}
