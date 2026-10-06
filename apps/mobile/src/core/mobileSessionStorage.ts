import * as SecureStore from 'expo-secure-store';

import type { AuthenticatedUser } from '@discordia/shared';

const MOBILE_SESSION_KEY = 'discordia.mobile-session';

export type StoredMobileSession = Readonly<{
  user: AuthenticatedUser;
  refreshToken: string;
}>;

export type MobileSessionStorage = Readonly<{
  clear(): Promise<void>;
  read(): Promise<StoredMobileSession | undefined>;
  write(session: StoredMobileSession): Promise<void>;
}>;

type SessionStorageAdapter = Readonly<{
  deleteItemAsync(key: string): Promise<void>;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
}>;

function isStoredMobileSession(value: unknown): value is StoredMobileSession {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  if (
    typeof candidate.refreshToken !== 'string' ||
    candidate.refreshToken.length === 0 ||
    typeof candidate.user !== 'object' ||
    candidate.user === null ||
    Array.isArray(candidate.user)
  ) {
    return false;
  }

  const user = candidate.user as Record<string, unknown>;

  return (
    typeof user.email === 'string' &&
    user.email.length > 0 &&
    typeof user.displayName === 'string' &&
    user.displayName.length > 0
  );
}

export function createMobileSessionStorage(
  storage?: SessionStorageAdapter,
): MobileSessionStorage {
  const resolvedStorage = storage ?? SecureStore;

  const clear = () => resolvedStorage.deleteItemAsync(MOBILE_SESSION_KEY);

  return {
    clear,

    async read() {
      const serialized = await resolvedStorage.getItemAsync(MOBILE_SESSION_KEY);

      if (!serialized) return undefined;

      try {
        const session: unknown = JSON.parse(serialized);

        if (isStoredMobileSession(session)) {
          return session;
        }
      } catch {
        // Corrupt local data must never restore an authenticated session.
      }

      await clear();
      return undefined;
    },

    write(session) {
      return resolvedStorage.setItemAsync(MOBILE_SESSION_KEY, JSON.stringify(session));
    },
  };
}

export const mobileSessionStorage = createMobileSessionStorage();
