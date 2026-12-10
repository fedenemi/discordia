/** Servers owns membership, mutes, and bans; Users supplies presentation names.
 * Neither a roster observation nor a navigation hint authorizes a command.
 * Mutes identify one membership while bans identify the user; keep that
 * distinction visible in confirmation and recovery.
 */
export type ModerationMember = Readonly<{
  membershipId: string;
  userId: string;
  displayName?: string;
  currentMute: CurrentMemberMute | null;
}>;
export type ModerationPage = Readonly<{
  serverId: string;
  accessVersion: string;
  members: readonly ModerationMember[];
  nextCursor: string | null;
}>;
export type BanCommand = Readonly<{
  userId: string;
  requestId: string;
  reason: string | null;
}>;
export type CurrentMemberMute = Readonly<{
  id: string;
  expiresAt: string;
}>;
export type MuteCommand = Readonly<{
  membershipId: string;
  requestId: string;
  expiresAt: string;
  reason: string | null;
}>;
export type MemberMute = Readonly<{
  id: string;
  serverId: string;
  membershipId: string;
  actorId: string;
  requestId: string;
  reason: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
}>;
export type ServerBan = Readonly<{
  id: string;
  serverId: string;
  userId: string;
  actorId: string;
  requestId: string;
  reason: string | null;
  createdAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
}>;
export type NamedServerBan = ServerBan & Readonly<{ displayName?: string }>;
export type ServerBanPage = Readonly<{
  serverId: string;
  bans: readonly ServerBan[];
  nextCursor: string | null;
}>;
/** One public Gateway boundary for the existing roster, command, and recovery
 * reads. Cancellation stops local waiting, not a dispatched server transaction.
 * Reusing the exact command key is safe only under the backend's current-actor
 * replay contract; no automatic write retry belongs in this adapter.
 */
export type ModerationAdapter = Readonly<{
  /** Older injected transports can omit expulsion; the UI then hides its action.
   * The exact membership is the retry identity and must never follow a rejoin.
   */
  kick?(
    serverId: string,
    membershipId: string,
    signal: AbortSignal,
  ): Promise<void>;
  listAudit(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<import('./moderationAudit').ModerationAuditPage>;
  listBans(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ServerBanPage>;
  revokeBan(
    serverId: string,
    banId: string,
    signal: AbortSignal,
  ): Promise<ServerBan>;
  list(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ModerationPage>;
  ban(
    serverId: string,
    command: BanCommand,
    signal: AbortSignal,
  ): Promise<ServerBan>;
  current(
    serverId: string,
    userId: string,
    signal: AbortSignal,
  ): Promise<ServerBan>;
  applyMute(
    serverId: string,
    command: MuteCommand,
    signal: AbortSignal,
  ): Promise<MemberMute>;
  currentMute(
    serverId: string,
    membershipId: string,
    signal: AbortSignal,
  ): Promise<MemberMute>;
  revokeMute(
    serverId: string,
    membershipId: string,
    muteId: string,
    signal: AbortSignal,
  ): Promise<void>;
  names(
    userIds: readonly string[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, string>>;
}> &
  Partial<import('./moderationReports').ModerationReportAdapter>;
export type ModerationErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'unavailable'
  | 'conflict'
  | 'invalid_input'
  | 'invalid_cursor'
  | 'service_unavailable'
  | 'uncertain'
  | 'report_already_pending'
  | 'report_request_conflict'
  | 'report_already_resolved'
  | 'message_validation_unavailable'
  | 'cancelled';
const messages: Record<ModerationErrorCode, string> = {
  session_expired: 'Tu sesión ya no está disponible.',
  forbidden:
    'No tenés permiso para esta acción o la jerarquía del miembro no lo permite.',
  unavailable: 'El servidor o miembro ya no está disponible para esta acción.',
  conflict: 'El estado cambió. Actualizá los miembros antes de continuar.',
  invalid_input: 'Revisá los datos de la acción.',
  invalid_cursor: 'La lista cambió. Actualizá desde la primera página.',
  service_unavailable: 'No pudimos consultar el estado. Podés reintentar.',
  uncertain:
    'No pudimos confirmar el resultado. Consultá el estado o reintentá la misma acción.',
  report_already_pending:
    'Ya enviaste un reporte pendiente sobre este mensaje o usuario.',
  report_request_conflict:
    'Este intento ya se usó para otro reporte. Cerralo e iniciá uno nuevo.',
  report_already_resolved:
    'Otro moderador ya resolvió este reporte con un resultado diferente.',
  message_validation_unavailable:
    'No pudimos verificar el mensaje en este momento. Intentá nuevamente más tarde.',
  cancelled: 'La consulta se canceló.',
};
export class ModerationError extends Error {
  constructor(public readonly code: ModerationErrorCode) {
    super(messages[code]);
    this.name = 'ModerationError';
  }
}

/** Mirror the request's raw code-point limit before normalizing as Servers does. */
export function validateBanReason(reason: string): string | undefined {
  if ([...reason].length > 500)
    return 'El motivo puede tener hasta 500 caracteres.';
  if (reason.includes('\0'))
    return 'El motivo no puede contener caracteres nulos.';
  return undefined;
}
/** Match Servers' Python strip: Unicode White_Space plus separator controls.
 * JavaScript trim also removes U+FEFF and misses U+0085/U+001C..U+001F. Using
 * Servers' rules avoids misclassifying a normalized acknowledgement as uncertain.
 */
export function normalizeBanReason(reason: string): string | null {
  return (
    reason.replace(
      // eslint-disable-next-line no-control-regex -- Servers strips separator controls.
      /^[\p{White_Space}\u001C-\u001F]+|[\p{White_Space}\u001C-\u001F]+$/gu,
      '',
    ) || null
  );
}
export function moderationError(error: unknown): ModerationError {
  return error instanceof ModerationError
    ? error
    : new ModerationError('service_unavailable');
}
