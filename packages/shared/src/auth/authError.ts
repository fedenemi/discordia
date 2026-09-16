export type AuthErrorCode =
  'invalid_credentials' | 'email_in_use' | 'login_failed';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
