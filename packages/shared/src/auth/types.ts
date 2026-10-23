export type AuthenticatedUser = Readonly<{
  email: string;
  displayName: string;
}>;

export type LoginInput = Readonly<{
  email: string;
  password: string;
}>;

export type TwoFactorMethod = 'totp' | 'recovery';

export type TwoFactorVerificationInput = Readonly<{
  method: TwoFactorMethod;
  code: string;
}>;

/**
 * Keep the first-factor proof inside the current login screen only. The
 * completion closure owns the opaque challenge, so platform UI cannot add an
 * email, persist it, or accidentally activate a session before Users returns
 * the final session response.
 */
export type TwoFactorLoginChallenge = Readonly<{
  kind: 'two_factor_required';
  expiresAt: string;
  complete(input: TwoFactorVerificationInput): Promise<AuthenticatedUser>;
}>;

export type LoginResult = AuthenticatedUser | TwoFactorLoginChallenge;
export type LoginHandler = (input: LoginInput) => Promise<LoginResult>;
export type LogoutHandler = () => Promise<void>;

export function isTwoFactorLoginChallenge(
  result: LoginResult,
): result is TwoFactorLoginChallenge {
  return 'kind' in result && result.kind === 'two_factor_required';
}

export type RegisterInput = LoginInput &
  Readonly<{
    username: string;
  }>;

export type RegisterHandler = (
  input: RegisterInput,
) => Promise<AuthenticatedUser>;

export type RecoveryCredentials = Readonly<{
  resetId: string;
  token: string;
}>;

export type PasswordResetInput = RecoveryCredentials &
  Readonly<{
    newPassword: string;
    newPasswordConfirmation: string;
  }>;

export interface PasswordRecoveryAdapter {
  requestPasswordRecovery(email: string): Promise<void>;
  resetPassword(input: PasswordResetInput): Promise<void>;
}

export interface AuthAdapter extends PasswordRecoveryAdapter {
  login(input: LoginInput): Promise<AuthenticatedUser>;
  register: RegisterHandler;
}
