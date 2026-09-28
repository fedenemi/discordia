import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
  setAuthenticatedUser,
} from './activeSession';
import { AuthError } from './authError';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  type AuthenticatedSession,
} from './gatewaySessionClient';
import { registerGatewayAccount } from './gatewayRegistration';
import { resolveProfileUser, type ProfileReader } from '../profile/profile';
import type {
  AuthenticatedUser,
  LoginHandler,
  LogoutHandler,
  RegisterHandler,
} from './types';

export type PersistentSessionRecord = Readonly<{
  user: AuthenticatedUser;
  refreshToken: string;
}>;

export type SessionPersistence = Readonly<{
  clear(): Promise<void>;
  read(): Promise<PersistentSessionRecord | undefined>;
  write(session: PersistentSessionRecord): Promise<void>;
}>;

export type PersistentGatewaySession = Readonly<{
  clearLocal(): Promise<void>;
  login: LoginHandler;
  logout: LogoutHandler;
  register: RegisterHandler;
  refresh(): Promise<void>;
  restore(): Promise<AuthenticatedUser | undefined>;
}>;

type PersistentGatewaySessionOptions = Readonly<{
  apiBaseUrl: string;
  fetch?: typeof fetch;
  persistence: SessionPersistence;
  profileReader?: ProfileReader;
}>;

function displayNameFromEmail(email: string): string {
  return email.split('@')[0] || email;
}

function requireRefreshToken(session: AuthenticatedSession): string {
  if (session.refreshToken) return session.refreshToken;
  throw new GatewaySessionError(
    'unexpected_response',
    'El servidor no devolvió una sesión móvil válida.',
  );
}

export function createPersistentGatewaySession({
  apiBaseUrl,
  fetch: fetchImplementation,
  persistence,
  profileReader,
}: PersistentGatewaySessionOptions): PersistentGatewaySession {
  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery: 'body',
    fetch: fetchImplementation,
  });

  async function persist(
    session: AuthenticatedSession,
    user: AuthenticatedUser,
  ): Promise<void> {
    await persistence.write({
      user,
      refreshToken: requireRefreshToken(session),
    });
    setActiveSession(session);
  }

  async function resolvePresentationUser(
    session: AuthenticatedSession,
    user: AuthenticatedUser,
  ): Promise<AuthenticatedUser> {
    if (!profileReader) return user;

    let resolvedUser: AuthenticatedUser;
    try {
      resolvedUser = await resolveProfileUser(user, profileReader);
    } catch {
      return user;
    }

    try {
      await persistence.write({
        user: resolvedUser,
        refreshToken: requireRefreshToken(session),
      });
    } catch {
      // The current name is still useful for this session when native storage is unavailable.
    }
    return resolvedUser;
  }

  async function clearLocal(): Promise<void> {
    try {
      await persistence.clear();
    } finally {
      clearActiveSession();
    }
  }

  return {
    clearLocal,
    async login(input) {
      try {
        const session = await client.createSession(input);
        const email = input.email.trim().toLowerCase();
        const user = { email, displayName: displayNameFromEmail(email) };
        await persist(session, user);
        return resolvePresentationUser(session, user);
      } catch (error) {
        if (error instanceof GatewaySessionError) {
          throw new AuthError('login_failed', error.message);
        }
        throw error;
      }
    },
    async logout() {
      const stored = await persistence.read();
      const refreshToken =
        getActiveSession()?.refreshToken ?? stored?.refreshToken;
      if (refreshToken) await client.revokeCurrentSession(refreshToken);
      await clearLocal();
    },
    async register(input) {
      const { session, user } = await registerGatewayAccount(client, input);
      await persist(session, user);
      return resolvePresentationUser(session, user);
    },
    async refresh() {
      const stored = await persistence.read();
      if (!stored) {
        throw new GatewaySessionError(
          'invalid_credentials',
          'No hay una sesión guardada para renovar.',
        );
      }
      await persist(
        await client.refreshSession(stored.refreshToken),
        stored.user,
      );
    },
    async restore() {
      try {
        const stored = await persistence.read();
        if (!stored) return undefined;
        const session = await client.refreshSession(stored.refreshToken);
        await persist(session, stored.user);
        const user = await resolvePresentationUser(session, stored.user);
        setAuthenticatedUser(user);
        return user;
      } catch {
        await clearLocal().catch(() => undefined);
        return undefined;
      }
    },
  };
}
