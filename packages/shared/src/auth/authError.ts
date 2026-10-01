export type AuthErrorCode =
  | 'invalid_credentials'
  | 'email_in_use'
  | 'invalid_email'
  | 'weak_password'
  | 'invalid_display_name'
  | 'login_failed'
  | 'registration_failed'
  | 'registration_uncertain'
  | 'recovery_failed'
  | 'recovery_rate_limited'
  | 'recovery_unavailable'
  | 'invalid_recovery_link'
  | 'password_confirmation_mismatch'
  | 'password_reset_failed';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
