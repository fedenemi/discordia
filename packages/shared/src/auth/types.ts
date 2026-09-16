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

export interface AuthAdapter {
  login(input: LoginInput): Promise<AuthenticatedUser>;
  register(input: RegisterInput): Promise<AuthenticatedUser>;
  requestPasswordRecovery(email: string): Promise<void>;
  resetPassword(password: string): Promise<void>;
}
