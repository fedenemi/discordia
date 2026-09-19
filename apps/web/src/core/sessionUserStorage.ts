import type {
  AuthenticatedUser,
  RefreshSessionHandler,
} from '@discordia/shared';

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
  storage: SessionStorage = globalThis.sessionStorage,
): void {
  storage.setItem(SESSION_USER_KEY, JSON.stringify(user));
}

export function forgetSessionUser(
  storage: SessionStorage = globalThis.sessionStorage,
): void {
  storage.removeItem(SESSION_USER_KEY);
}

export function readSessionUser(
  storage: SessionStorage = globalThis.sessionStorage,
): AuthenticatedUser | undefined {
  const serialized = storage.getItem(SESSION_USER_KEY);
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

export async function restoreSessionUser(
  refreshSession: RefreshSessionHandler,
  storage: SessionStorage = globalThis.sessionStorage,
): Promise<AuthenticatedUser | undefined> {
  const user = readSessionUser(storage);
  if (!user) return undefined;
  try {
    await refreshSession();
    return user;
  } catch {
    forgetSessionUser(storage);
    return undefined;
  }
}
