export const TOTP_CODE_LENGTH = 6;
export const RECOVERY_CODE_MAX_LENGTH = 64;

const TOTP_PATTERN = /^[0-9]{6}$/;
const MANUAL_SECRET_PATTERN = /^[A-Z2-7]+$/;

export type TwoFactorState = Readonly<{
  enabled: boolean;
  confirmedAt?: string;
}>;

export type TotpEnrollment = Readonly<{
  provisioningUri: string;
  manualKey: string;
  expiresAt: string;
}>;

export type TotpConfirmation = Readonly<{
  recoveryCodes: readonly string[];
  confirmedAt: string;
}>;

export interface TwoFactorAdapter {
  read(signal?: AbortSignal): Promise<TwoFactorState>;
  start(signal?: AbortSignal): Promise<TotpEnrollment>;
  confirm(code: string, signal?: AbortSignal): Promise<TotpConfirmation>;
  disable(password: string, signal?: AbortSignal): Promise<void>;
}

export type TwoFactorErrorCode =
  | 'already_enabled'
  | 'attempts_exceeded'
  | 'invalid_challenge'
  | 'invalid_code'
  | 'invalid_password'
  | 'invalid_request'
  | 'not_enabled'
  | 'request_uncertain'
  | 'session_expired'
  | 'setup_unavailable'
  | 'unexpected_response'
  | 'unavailable';

export class TwoFactorError extends Error {
  constructor(
    public readonly code: TwoFactorErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TwoFactorError';
  }
}

export function validateTotpCode(code: string): string | undefined {
  if (!code) return 'Ingresá el código de seis dígitos.';
  return TOTP_PATTERN.test(code)
    ? undefined
    : 'El código debe tener exactamente seis dígitos.';
}

export function validateRecoveryCode(code: string): string | undefined {
  const value = code.trim();
  if (!value) return 'Ingresá un código de recuperación.';
  if (value.length > RECOVERY_CODE_MAX_LENGTH)
    return 'El código de recuperación es demasiado largo.';
  return undefined;
}

export function validateCurrentPassword(password: string): string | undefined {
  return password ? undefined : 'Ingresá tu contraseña actual.';
}

/**
 * Extract the manual TOTP seed only from the Users-owned provisioning shape.
 * Rejecting another scheme or malformed seed prevents a compromised response
 * from turning the QR surface into a link or arbitrary data renderer.
 */
export function manualKeyFromProvisioningUri(uri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new TwoFactorError(
      'unexpected_response',
      'El servidor devolvió una configuración 2FA inválida.',
    );
  }
  const secret = parsed.searchParams.get('secret') ?? '';
  if (
    parsed.protocol !== 'otpauth:' ||
    parsed.hostname !== 'totp' ||
    !MANUAL_SECRET_PATTERN.test(secret)
  ) {
    throw new TwoFactorError(
      'unexpected_response',
      'El servidor devolvió una configuración 2FA inválida.',
    );
  }
  return secret;
}
