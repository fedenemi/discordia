import { AuthError } from './authError';
import type {
  AuthAdapter,
  AuthenticatedUser,
  LoginInput,
  RegisterInput,
} from './types';

const DEMO_ACCOUNT = {
  email: 'alex.gamer@gmail.com',
  password: 'Discordia1',
  displayName: 'AlexGamer',
} as const;

const MOCK_DELAY_MS = 350;

function delay(): Promise<void> {
  return new Promise((resolve) =>
    globalThis.setTimeout(resolve, MOCK_DELAY_MS),
  );
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const mockAuthAdapter: AuthAdapter = {
  async login(input: LoginInput): Promise<AuthenticatedUser> {
    await delay();
    if (
      normalizeEmail(input.email) !== DEMO_ACCOUNT.email ||
      input.password !== DEMO_ACCOUNT.password
    ) {
      throw new AuthError(
        'invalid_credentials',
        'El correo o la contraseña son incorrectos.',
      );
    }
    return {
      email: DEMO_ACCOUNT.email,
      displayName: DEMO_ACCOUNT.displayName,
    };
  },

  async register(input: RegisterInput): Promise<AuthenticatedUser> {
    await delay();
    if (normalizeEmail(input.email) === DEMO_ACCOUNT.email) {
      throw new AuthError(
        'email_in_use',
        'Ese correo electrónico ya está en uso.',
      );
    }
    return {
      email: normalizeEmail(input.email),
      displayName: input.username.trim(),
    };
  },

  async requestPasswordRecovery(): Promise<void> {
    await delay();
  },

  async resetPassword(): Promise<void> {
    await delay();
  },
};
