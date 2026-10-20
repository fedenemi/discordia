/** Owner deletion contracts. Acceptance is terminal locally; only a completed
 * operation proves remote purge. Recovery locators never supply authorization.
 */
import { ServerError, isNavigationOrderVersion } from './servers';

export type ServerDeletionOperation = Readonly<{
  serverId: string;
  deletionEventId: string;
  accessVersion: string;
  requestedAt: string;
}> &
  (
    | Readonly<{ status: 'pending'; completedAt: null }>
    | Readonly<{ status: 'completed'; completedAt: string }>
  );
export type ServerDeletionAdapter = Readonly<{
  confirm(
    serverId: string,
    input: Readonly<{ confirmServerName: string }>,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
  status(
    serverId: string,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
}>;
export type ServerDeletionFailure = Readonly<{
  code:
    | 'owner_required'
    | 'server_unavailable'
    | 'invalid_confirmation'
    | 'session_expired'
    | 'outcome_uncertain'
    | 'recovery_unavailable'
    | 'recovery_storage_unavailable';
  message: string;
}>;
export type ServerDeletionRecoveryStore = Readonly<{
  read(userId: string): Promise<readonly string[]>;
  remember(userId: string, serverId: string): Promise<void>;
  forget(userId: string, serverId: string): Promise<void>;
}>;
export type ServerDeletionPhase =
  | 'closed'
  | 'loading'
  | 'confirming'
  | 'submitting'
  | 'accepted_pending'
  | 'completed'
  | 'denied'
  | 'invalid_confirmation'
  | 'outcome_uncertain';
export type ServerDeletionState = Readonly<{
  serverId: string;
  serverName: string | null;
  isOwner: boolean | null;
  confirmation: string;
  phase: ServerDeletionPhase;
  operation: ServerDeletionOperation | null;
  error: ServerDeletionFailure | null;
  checking: boolean;
}>;
export type ServerDeletionActions = Readonly<{
  open(): Promise<void>;
  editConfirmation(value: string): void;
  confirm(): Promise<void>;
  cancel(): void;
  checkStatus(): Promise<void>;
}>;

const messages: Record<ServerDeletionFailure['code'], string> = {
  owner_required: 'Solo el propietario actual puede eliminar el servidor.',
  server_unavailable: 'Este servidor no está disponible.',
  invalid_confirmation: 'Ingresá el nombre actual del servidor para confirmar.',
  session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
  outcome_uncertain:
    'No pudimos confirmar la eliminación. Comprobá su estado antes de volver a intentarlo.',
  recovery_unavailable:
    'No pudimos comprobar la eliminación. Intentá comprobarla nuevamente.',
  recovery_storage_unavailable:
    'No pudimos guardar la referencia de recuperación. No se solicitó la eliminación.',
};

/** Safe failures carry no raw provider text, confirmation or credential data. */
export class ServerDeletionError
  extends ServerError
  implements ServerDeletionFailure
{
  constructor(public readonly code: ServerDeletionFailure['code']) {
    super(
      messages[code],
      code === 'outcome_uncertain',
      code === 'session_expired' ||
        code === 'server_unavailable' ||
        code === 'owner_required',
    );
    this.name = 'ServerDeletionError';
  }
}

// Python str.isspace includes U+0085 and U+001C..1F, but excludes JS's U+FEFF.
/* oxlint-disable no-control-regex -- Python strip explicitly includes these control characters. */
const outerWhitespace =
  /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu;
/* oxlint-enable no-control-regex */

/** Mirror the owner's raw-length, Python-strip and printable rules. Do not
 * normalize Unicode or reuse creation validation: both can change consent.
 */
export function normalizeDeletionConfirmation(value: string): string | null {
  const length = [...value].length;
  if (length < 1 || length > 100 || value.includes('\0')) return null;
  const stripped = value.replace(outerWhitespace, '');
  if (!stripped || /[\p{C}\p{Z}]/u.test(stripped.replaceAll(' ', '')))
    return null;
  return stripped;
}

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export function isDeletionServerId(value: string): boolean {
  return uuid.test(value);
}

/** Validate calendar values and compare fractional instants without rounding
 * through Date's millisecond precision. The wire contract requires UTC.
 */
function utcInstant(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/.exec(
      value,
    );
  if (!match) return null;
  const date = new Date(`${match[1]}Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 19) !== match[1] ||
    match[1].startsWith('0000')
  )
    return null;
  return (
    BigInt(date.getTime()) * 1_000_000n +
    BigInt((match[2] ?? '').padEnd(9, '0'))
  );
}

/** Reject partial or foreign operations. This representation alone establishes
 * acceptance, so permissive parsing would cause irreversible local withdrawal.
 */
export function parseServerDeletionOperation(
  value: unknown,
  serverId: string,
): ServerDeletionOperation {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid deletion operation');
  const v = value as Record<string, unknown>;
  const fields = [
    'server_id',
    'deletion_event_id',
    'access_version',
    'status',
    'requested_at',
    'completed_at',
  ];
  const requested = utcInstant(v.requested_at);
  const completed = utcInstant(v.completed_at);
  if (
    Object.keys(v).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(v, key)) ||
    v.server_id !== serverId ||
    !uuid.test(serverId) ||
    typeof v.deletion_event_id !== 'string' ||
    !uuid.test(v.deletion_event_id) ||
    typeof v.access_version !== 'string' ||
    !isNavigationOrderVersion(v.access_version) ||
    requested === null ||
    !(
      (v.status === 'pending' && v.completed_at === null) ||
      (v.status === 'completed' && completed !== null && completed >= requested)
    )
  ) {
    throw new Error('Invalid deletion operation');
  }
  const base = {
    serverId,
    deletionEventId: v.deletion_event_id,
    accessVersion: v.access_version,
    requestedAt: v.requested_at as string,
  };
  return v.status === 'pending'
    ? { ...base, status: 'pending', completedAt: null }
    : { ...base, status: 'completed', completedAt: v.completed_at as string };
}

/** A failed or conflicting check cannot erase established terminal knowledge. */
export function assertDeletionProgress(
  previous: ServerDeletionOperation | null,
  next: ServerDeletionOperation,
): void {
  if (
    previous &&
    (previous.serverId !== next.serverId ||
      previous.deletionEventId !== next.deletionEventId ||
      previous.accessVersion !== next.accessVersion ||
      previous.requestedAt !== next.requestedAt ||
      (previous.status === 'completed' &&
        (next.status !== 'completed' ||
          previous.completedAt !== next.completedAt)))
  ) {
    throw new ServerDeletionError('recovery_unavailable');
  }
}
