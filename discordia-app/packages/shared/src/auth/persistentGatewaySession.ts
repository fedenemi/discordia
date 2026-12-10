import {
  clearActiveSession,
  getActiveSession,
  getSessionState,
  setActiveSession,
  setAuthenticatedUser,
} from './activeSession';
import { AuthError } from './authError';
import { isInvalidStoredSession } from './sessionRestoration';
import { createGatewayPinClient } from './gatewayPinClient';
import {
  createGatewaySessionClient,
  GatewaySessionError,
  isGatewayTwoFactorChallenge,
  type AuthenticatedSession,
  type SessionIdentity,
} from './gatewaySessionClient';
import { gatewayTwoFactorError } from './gatewayLogin';
import { registerGatewayAccount } from './gatewayRegistration';
import {
  PinAccessError,
  type PinAccountReference,
  type PinCredentialPersistence,
  type PinEnrollmentHandler,
  type PinLoginHandler,
} from './pin';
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
  acceptSession(
    session: AuthenticatedSession,
    user: AuthenticatedUser,
    signal: AbortSignal,
  ): Promise<AuthenticatedUser>;
  clearLocal(): Promise<void>;
  clearPinCredential(): Promise<void>;
  enrollPin: PinEnrollmentHandler;
  login: LoginHandler;
  loginWithPin: PinLoginHandler;
  logout: LogoutHandler;
  readPinAccount(): Promise<PinAccountReference | undefined>;
  register: RegisterHandler;
  refresh(): Promise<void>;
  restore(): Promise<AuthenticatedUser | undefined>;
}>;

type PersistentGatewaySessionOptions = Readonly<{
  apiBaseUrl: string;
  fetch?: typeof fetch;
  persistence: SessionPersistence;
  pinPersistence?: PinCredentialPersistence;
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

/**
 * Build a Mobile Gateway session boundary backed by the supplied persistence.
 * The returned methods share one instance-local queue so refresh-token reads,
 * rotation, persistence, and optional profile enrichment complete in order.
 * Logout therefore waits for a pending rotation and revokes with the current
 * token before local state is cleared. This protects the one-use token and
 * prevents stale writes, but does not coordinate another factory instance,
 * device, or external storage writer.
 */
export function createPersistentGatewaySession({
  apiBaseUrl,
  fetch: fetchImplementation,
  persistence,
  pinPersistence,
  profileReader,
}: PersistentGatewaySessionOptions): PersistentGatewaySession {
  let operationTail: Promise<void> = Promise.resolve();

  type SessionIdentitySnapshot = Pick<SessionIdentity, 'userId' | 'sessionId'>;

  /**
   * Serialize every lifecycle operation that can read or change the stored
   * refresh token. Keeping the turn through Gateway calls, persistence, and the
   * optional profile read prevents this instance's one-use token from being
   * submitted twice or overwritten by an older profile write. A failed caller
   * still receives its own error, while the recovered tail lets later session
   * operations proceed. This coordinates only this factory instance in this
   * process; other devices, instances, and external SecureStore writers remain
   * outside the guarantee.
   */
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = operationTail.then(operation);
    operationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  const client = createGatewaySessionClient({
    apiBaseUrl,
    refreshTokenDelivery: 'body',
    fetch: fetchImplementation,
  });
  const pinClient = createGatewayPinClient({
    apiBaseUrl,
    fetch: fetchImplementation,
  });

  async function readPinCredential() {
    if (!pinPersistence) return undefined;
    try {
      return await pinPersistence.read();
    } catch {
      throw new PinAccessError(
        'storage_unavailable',
        'No pudimos acceder a la vinculación segura del PIN.',
      );
    }
  }

  async function clearPinCredentialDuringTurn(): Promise<void> {
    if (!pinPersistence) return;
    try {
      await pinPersistence.clear();
    } catch {
      throw new PinAccessError(
        'storage_unavailable',
        'No pudimos limpiar la vinculación segura del PIN.',
      );
    }
  }

  async function retirePinForAnotherAccount(userId: string): Promise<void> {
    if (!pinPersistence) return;
    try {
      const record = await pinPersistence.read();
      if (record && record.account.userId !== userId) {
        await pinPersistence.clear();
      }
    } catch {
      // A successful full login stays valid when optional PIN storage is unavailable.
    }
  }

  /** Capture identity at admission so queued work can detect a replacement. */
  function captureSessionIdentity(): SessionIdentitySnapshot | undefined {
    const identity = getActiveSession()?.identity;
    return identity
      ? { userId: identity.userId, sessionId: identity.sessionId }
      : undefined;
  }

  /**
   * Reject a queued renewal when its caller's session has since changed.
   * Absence is captured too, so a startup restore cannot replace a login that
   * completed while that restore was waiting for its turn.
   */
  function isSessionIdentityCurrent(
    expected: SessionIdentitySnapshot | undefined,
  ): boolean {
    const current = getActiveSession()?.identity;
    if (!expected) return current === undefined;
    return (
      current?.userId === expected.userId &&
      current?.sessionId === expected.sessionId
    );
  }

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

  /**
   * Clear persistence and in-memory authentication while already holding the
   * queue turn. The active session is cleared even if SecureStore rejects; a
   * caller translating a refresh failure can then preserve that original
   * failure instead of replacing it with a cleanup error.
   */
  async function clearLocalDuringTurn(): Promise<void> {
    try {
      await persistence.clear();
    } finally {
      clearActiveSession();
    }
  }

  return {
    acceptSession(session, user, signal) {
      return enqueue(async () => {
        if (signal.aborted) throw new Error('Login cancelled');
        try {
          await persist(session, user);
          if (signal.aborted) throw new Error('Login cancelled');
          await retirePinForAnotherAccount(session.identity.userId);
          if (signal.aborted) throw new Error('Login cancelled');
          const resolvedUser = await resolvePresentationUser(session, user);
          if (signal.aborted) throw new Error('Login cancelled');
          return resolvedUser;
        } catch (error) {
          // SecureStore cannot cancel a write. Keep the queue turn until an
          // abandoned adoption is removed, including any profile-label rewrite.
          if (signal.aborted) await clearLocalDuringTurn();
          throw error;
        }
      });
    },
    clearLocal() {
      return enqueue(clearLocalDuringTurn);
    },
    clearPinCredential() {
      return enqueue(clearPinCredentialDuringTurn);
    },
    enrollPin(pin) {
      return enqueue(async () => {
        const session = getActiveSession();
        const user = getSessionState().user;
        if (!session || !user || !pinPersistence) {
          throw new PinAccessError(
            'enrollment_unavailable',
            'Necesitás una sesión activa y almacenamiento seguro para configurar el PIN.',
          );
        }

        const enrolled = await pinClient.enroll(pin);
        const account = { userId: session.identity.userId, user };
        try {
          await pinPersistence.write({
            account,
            deviceCredential: enrolled.deviceCredential,
          });
        } catch {
          throw new PinAccessError(
            'storage_unavailable',
            'El servidor aceptó el PIN, pero no pudimos guardar la vinculación segura en este dispositivo.',
          );
        }
        return account;
      });
    },
    async login(input) {
      return enqueue(async () => {
        try {
          const result = await client.beginPasswordSession(input);
          const email = input.email.trim().toLowerCase();
          const user = { email, displayName: displayNameFromEmail(email) };
          if (isGatewayTwoFactorChallenge(result)) {
            return {
              kind: 'two_factor_required' as const,
              expiresAt: result.expiresAt,
              complete: (factor) =>
                enqueue(async () => {
                  try {
                    const session = await client.completeTwoFactorSession(
                      result.challenge,
                      factor,
                    );
                    await persist(session, user);
                    await retirePinForAnotherAccount(session.identity.userId);
                    return await resolvePresentationUser(session, user);
                  } catch (error) {
                    if (error instanceof GatewaySessionError)
                      throw gatewayTwoFactorError(error);
                    throw error;
                  }
                }),
            };
          }
          await persist(result, user);
          await retirePinForAnotherAccount(result.identity.userId);
          return await resolvePresentationUser(result, user);
        } catch (error) {
          if (error instanceof GatewaySessionError) {
            throw new AuthError('login_failed', error.message);
          }
          throw error;
        }
      });
    },
    loginWithPin(pin) {
      return enqueue(async () => {
        const record = await readPinCredential();
        if (!record) {
          throw new PinAccessError(
            'credential_unavailable',
            'Este dispositivo no tiene una vinculación válida para ingresar con PIN.',
          );
        }

        const session = await pinClient.createSession(
          record.deviceCredential,
          pin,
        );
        if (session.identity.userId !== record.account.userId) {
          await client
            .revokeCurrentSession(session.refreshToken)
            .catch(() => undefined);
          await clearPinCredentialDuringTurn().catch(() => undefined);
          throw new PinAccessError(
            'unexpected_response',
            'La sesión recibida no corresponde a la cuenta vinculada.',
          );
        }

        await persist(session, record.account.user);
        return resolvePresentationUser(session, record.account.user);
      });
    },
    async logout() {
      return enqueue(async () => {
        const stored = await persistence.read();
        const refreshToken =
          getActiveSession()?.refreshToken ?? stored?.refreshToken;
        if (refreshToken) await client.revokeCurrentSession(refreshToken);
        await clearLocalDuringTurn();
      });
    },
    async register(input) {
      return enqueue(async () => {
        const { session, user } = await registerGatewayAccount(client, input);
        await persist(session, user);
        await retirePinForAnotherAccount(session.identity.userId);
        return resolvePresentationUser(session, user);
      });
    },
    readPinAccount() {
      return enqueue(async () => {
        const record = await readPinCredential();
        return record?.account;
      });
    },
    refresh() {
      const expectedIdentity = captureSessionIdentity();
      return enqueue(async () => {
        if (!isSessionIdentityCurrent(expectedIdentity)) return;
        try {
          const stored = await persistence.read();
          if (!stored) {
            throw new GatewaySessionError(
              'invalid_credentials',
              'No hay una sesión guardada para renovar.',
            );
          }
          const session = await client.refreshSession(stored.refreshToken);
          await persist(session, stored.user);
        } catch (error) {
          // Only a rejected credential ends the saved login. A network or
          // service failure leaves validity unknown, so the token is kept and
          // the caller may retry instead of forcing a new sign-in.
          if (isInvalidStoredSession(error)) {
            await clearLocalDuringTurn().catch(() => undefined);
          }
          throw error;
        }
      });
    },
    /**
     * A cold start must prove the saved session before publishing any identity.
     * Only a credential rejection removes the native record. An unavailable
     * network, response or store rejects to the startup gate with no active
     * session, retaining the record for explicit retry. If a lost response had
     * already rotated the token, Users will reject that old token on retry;
     * this does not introduce a grace period or guarantee offline recovery.
     */
    restore() {
      const expectedIdentity = captureSessionIdentity();
      return enqueue(async () => {
        if (!isSessionIdentityCurrent(expectedIdentity)) return undefined;
        try {
          const stored = await persistence.read();
          if (!stored) return undefined;
          const session = await client.refreshSession(stored.refreshToken);
          await persist(session, stored.user);
          const user = await resolvePresentationUser(session, stored.user);
          setAuthenticatedUser(user);
          return user;
        } catch (error) {
          clearActiveSession();
          if (!isInvalidStoredSession(error)) throw error;
          await clearLocalDuringTurn().catch(() => undefined);
          return undefined;
        }
      });
    },
  };
}
