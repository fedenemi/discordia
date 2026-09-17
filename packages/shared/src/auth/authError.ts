export type AuthErrorCode =
  | 'invalid_credentials'
  | 'email_in_use'
  | 'invalid_email'
  | 'weak_password'
  | 'invalid_display_name'
  | 'login_failed'
  | 'registration_failed';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
