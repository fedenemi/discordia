import type { AuthenticatedUser } from './types';

export const PIN_MIN_LENGTH = 6;
export const PIN_MAX_LENGTH = 64;

const PIN_PATTERN = /^[0-9]+$/;
const DEVICE_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type PinAccountReference = Readonly<{
  userId: string;
  user: AuthenticatedUser;
}>;

export type PinCredentialRecord = Readonly<{
  account: PinAccountReference;
  deviceCredential: string;
}>;

export type PinCredentialPersistence = Readonly<{
  clear(): Promise<void>;
  read(): Promise<PinCredentialRecord | undefined>;
  write(record: PinCredentialRecord): Promise<void>;
}>;

export type PinEnrollment = Readonly<{
  createdAt: string;
  deviceCredential: string;
}>;

export type PinAccessErrorCode =
  | 'credential_unavailable'
  | 'enrollment_unavailable'
  | 'invalid_pin_credentials'
  | 'invalid_request'
  | 'pin_temporarily_locked'
  | 'rate_limited'
  | 'request_uncertain'
  | 'storage_unavailable'
  | 'unexpected_response';

export class PinAccessError extends Error {
  constructor(
    public readonly code: PinAccessErrorCode,
    message: string,
    public readonly retryAt?: string,
  ) {
    super(message);
    this.name = 'PinAccessError';
  }
}

export type PinEnrollmentHandler = (
  pin: string,
) => Promise<PinAccountReference>;

export type PinLoginHandler = (pin: string) => Promise<AuthenticatedUser>;

export function validatePin(pin: string): string | undefined {
  if (!pin) return 'Ingresá tu PIN.';
  if (!PIN_PATTERN.test(pin)) return 'El PIN debe contener solo números.';
  if (pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) {
    return `Usá entre ${PIN_MIN_LENGTH} y ${PIN_MAX_LENGTH} dígitos.`;
  }
  return undefined;
}

export function validatePinConfirmation(
  pin: string,
  confirmation: string,
): string | undefined {
  if (!confirmation) return 'Confirmá tu PIN.';
  return confirmation === pin ? undefined : 'Los PIN no coinciden.';
}

export function isValidDeviceCredential(value: string): boolean {
  return DEVICE_CREDENTIAL_PATTERN.test(value);
}
