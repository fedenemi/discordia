export type AuthenticatedUser = Readonly<{
  email: string;
  displayName: string;
}>;

export type LoginInput = Readonly<{
  email: string;
  password: string;
}>;

export type LoginHandler = (input: LoginInput) => Promise<AuthenticatedUser>;
export type LogoutHandler = () => Promise<void>;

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
