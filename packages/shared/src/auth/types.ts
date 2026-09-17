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

export interface AuthAdapter {
  login(input: LoginInput): Promise<AuthenticatedUser>;
  register: RegisterHandler;
  requestPasswordRecovery(email: string): Promise<void>;
  resetPassword(password: string): Promise<void>;
}
