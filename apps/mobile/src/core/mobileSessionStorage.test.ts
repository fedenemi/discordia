import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({}));

import { createMobileSessionStorage } from './mobileSessionStorage';

const storedSession = {
  user: { email: 'user@example.test', displayName: 'User' },
  refreshToken: 'refresh-token',
};

function createSecureStore(initialValue: string | null = null) {
  let value = initialValue;
  return {
    deleteItemAsync: vi.fn(async () => {
      value = null;
    }),
    getItemAsync: vi.fn(async () => value),
    setItemAsync: vi.fn(async (_key: string, next: string) => {
      value = next;
    }),
  };
}

describe('Mobile session storage', () => {
  it('stores the refresh token and presentation identity together', async () => {
    const secureStore = createSecureStore();
    const storage = createMobileSessionStorage(secureStore);

    await storage.write(storedSession);

    await expect(storage.read()).resolves.toEqual(storedSession);
    expect(secureStore.setItemAsync).toHaveBeenCalledWith(
      'discordia.mobile-session',
      JSON.stringify(storedSession),
    );
  });

  it.each([
    '{bad json',
    JSON.stringify({ user: storedSession.user }),
    JSON.stringify({ refreshToken: '', user: storedSession.user }),
    JSON.stringify({ refreshToken: 'token', user: { email: '' } }),
  ])('removes malformed persisted data', async serialized => {
    const secureStore = createSecureStore(serialized);
    const storage = createMobileSessionStorage(secureStore);

    await expect(storage.read()).resolves.toBeUndefined();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith('discordia.mobile-session');
  });

  it('does not delete storage when no session exists', async () => {
    const secureStore = createSecureStore();
    const storage = createMobileSessionStorage(secureStore);

    await expect(storage.read()).resolves.toBeUndefined();
    expect(secureStore.deleteItemAsync).not.toHaveBeenCalled();
  });
});
