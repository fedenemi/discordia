import type {
  AuthenticatedUser,
  RefreshSessionHandler,
} from '@discordia/shared';
import { clearActiveSession, isInvalidStoredSession } from '@discordia/shared';

const SESSION_USER_KEY = 'discordia.session-user';

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isAuthenticatedUser(value: unknown): value is AuthenticatedUser {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.email === 'string' &&
    candidate.email.length > 0 &&
    typeof candidate.displayName === 'string' &&
    candidate.displayName.length > 0
  );
}

export function rememberSessionUser(
  user: AuthenticatedUser,
  storage: SessionStorage = globalThis.localStorage,
): void {
  storage.setItem(SESSION_USER_KEY, JSON.stringify(user));
}

export function forgetSessionUser(
  storage: SessionStorage = globalThis.localStorage,
): void {
  storage.removeItem(SESSION_USER_KEY);
  if (storage === globalThis.localStorage) {
    globalThis.sessionStorage.removeItem(SESSION_USER_KEY);
  }
}

export function readSessionUser(
  storage: SessionStorage = globalThis.localStorage,
): AuthenticatedUser | undefined {
  const serialized =
    storage.getItem(SESSION_USER_KEY) ??
    (storage === globalThis.localStorage
      ? globalThis.sessionStorage.getItem(SESSION_USER_KEY)
      : null);
  if (!serialized) return undefined;
  try {
    const user: unknown = JSON.parse(serialized);
    if (isAuthenticatedUser(user)) return user;
  } catch {
    // Invalid presentation data never authenticates a user.
  }
  forgetSessionUser(storage);
  return undefined;
}

/**
 * Share presentation identity across same-origin tabs, but authenticate only by
 * refreshing the HttpOnly cookie through Gateway. A newly opened invitation tab
 * has empty sessionStorage even while that browser cookie is still valid.
 * Legacy tab-only labels migrate after successful refresh. Rejected credentials
 * clear both labels; an unavailable check preserves them and rejects so startup
 * can offer an explicit retry without mounting protected screens. No access
 * token, refresh token or invitation is persisted in this presentation cache.
 */
export async function restoreSessionUser(
  refreshSession: RefreshSessionHandler,
  storage: SessionStorage = globalThis.localStorage,
): Promise<AuthenticatedUser | undefined> {
  const user = readSessionUser(storage);
  if (!user) return undefined;
  try {
    await refreshSession();
    rememberSessionUser(user, storage);
    if (storage === globalThis.localStorage) {
      globalThis.sessionStorage.removeItem(SESSION_USER_KEY);
    }
    return user;
  } catch (error) {
    clearActiveSession();
    if (!isInvalidStoredSession(error)) throw error;
    forgetSessionUser(storage);
    return undefined;
  }
}
