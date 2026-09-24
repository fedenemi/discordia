/** Invitation management data is separate from the one-time bearer link.
 * Servers owns authority and validity; client validation only improves feedback.
 * These types never grant membership or authenticate the person holding a link.
 */
export type Invitation = Readonly<{
  id: string;
  serverId: string;
  createdByUserId: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: string | null;
}>;

export type InvitationInput = Readonly<{
  expiresAt: string | null;
  maxUses: number | null;
}>;

export const invitationExpiryOptions = [
  { value: '30m', label: '30 minutos', milliseconds: 30 * 60 * 1_000 },
  { value: '1h', label: '1 hora', milliseconds: 60 * 60 * 1_000 },
  { value: '6h', label: '6 horas', milliseconds: 6 * 60 * 60 * 1_000 },
  { value: '12h', label: '12 horas', milliseconds: 12 * 60 * 60 * 1_000 },
  { value: '1d', label: '1 día', milliseconds: 24 * 60 * 60 * 1_000 },
  { value: '7d', label: '7 días', milliseconds: 7 * 24 * 60 * 60 * 1_000 },
  { value: '30d', label: '30 días', milliseconds: 30 * 24 * 60 * 60 * 1_000 },
  { value: 'never', label: 'Nunca', milliseconds: null },
] as const;

export type InvitationExpiry =
  (typeof invitationExpiryOptions)[number]['value'];
export const defaultInvitationExpiry: InvitationExpiry = '7d';

export type CreatedInvitation = Readonly<{
  invitation: Invitation;
  inviteUrl: string;
}>;

export type InvitationPage = Readonly<{
  invitations: readonly Invitation[];
  nextCursor: string | null;
}>;

/** A real external boundary; presentation tests provide a controlled adapter.
 * Aborting stops local waiting, not a mutation that Servers may already commit.
 */
export type InvitationsAdapter = Readonly<{
  list(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<InvitationPage>;
  create(
    serverId: string,
    input: InvitationInput,
    signal: AbortSignal,
  ): Promise<CreatedInvitation>;
  revoke(
    serverId: string,
    invitationId: string,
    signal: AbortSignal,
  ): Promise<void>;
}>;

export type InvitationErrorCode =
  | 'session_expired'
  | 'unavailable'
  | 'invalid_input'
  | 'service_unavailable'
  | 'network_error'
  | 'unexpected_response'
  | 'creation_uncertain';

const messages: Record<InvitationErrorCode, string> = {
  session_expired: 'La sesión terminó. Volvé a iniciar sesión.',
  unavailable:
    'Las invitaciones no están disponibles o no tenés permiso para administrarlas.',
  invalid_input:
    'Revisá la duración y el límite de usos. El vencimiento debe seguir siendo futuro.',
  service_unavailable:
    'El servicio de invitaciones no está disponible temporalmente. Intentá más tarde.',
  network_error:
    'No pudimos confirmar la operación. Revisá tu conexión y actualizá la lista.',
  unexpected_response:
    'El servidor devolvió una respuesta inesperada. Actualizá la lista.',
  creation_uncertain:
    'No pudimos confirmar la creación. La invitación puede haberse creado, pero no podemos recuperar su enlace. Actualizá la lista para revisar o revocar invitaciones antes de crear otra.',
};

export class InvitationError extends Error {
  constructor(public readonly code: InvitationErrorCode) {
    super(messages[code]);
    this.name = 'InvitationError';
  }
}

export function invitationError(error: unknown): InvitationError {
  return error instanceof InvitationError
    ? error
    : new InvitationError('network_error');
}

/** Convert the chosen lifetime to the exact instant required by Servers.
 * "Never" follows the null contract. Each explicit create attempt gets its full
 * selected lifetime; the client never replays a command automatically.
 */
export function validateInvitationInput(
  expiry: string,
  maxUses: string,
  now = Date.now(),
) {
  const expiryOption = invitationExpiryOptions.find(
    (option) => option.value === expiry,
  );
  const count = maxUses.trim() ? Number(maxUses) : null;
  const expiryError = expiryOption
    ? undefined
    : 'Elegí una duración disponible.';
  const usesError =
    count !== null &&
    (!/^\d+$/.test(maxUses.trim()) ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 2_147_483_647)
      ? 'Ingresá un número entero entre 1 y 2147483647, o dejá el campo vacío.'
      : undefined;
  const input: InvitationInput | undefined =
    expiryError || usesError
      ? undefined
      : {
          expiresAt:
            expiryOption?.milliseconds === null
              ? null
              : new Date(now + (expiryOption?.milliseconds ?? 0)).toISOString(),
          maxUses: count,
        };
  return { input, expiryError, usesError };
}
