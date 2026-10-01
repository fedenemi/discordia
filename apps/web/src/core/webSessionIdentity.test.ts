import { describe, expect, it, vi } from 'vitest';

import { createWebSessionIdentityResolver } from './webSessionIdentity';

const user = { email: 'user@example.test', displayName: 'user' };

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  };
}

describe('Web session identity resolver', () => {
  it('uses and persists the authoritative profile name', async () => {
    const storage = createStorage();
    const resolve = createWebSessionIdentityResolver(
      vi.fn().mockResolvedValue({
        displayName: 'Nombre real',
        avatarUrl: null,
        description: null,
        registeredAt: null,
      }),
      storage,
    );

    await expect(resolve(user)).resolves.toEqual({
      email: 'user@example.test',
      displayName: 'Nombre real',
    });
    expect(storage.setItem).toHaveBeenCalledWith(
      'discordia.session-user',
      JSON.stringify({
        email: 'user@example.test',
        displayName: 'Nombre real',
      }),
    );
  });

  it('persists the existing name when profile loading fails', async () => {
    const storage = createStorage();
    const resolve = createWebSessionIdentityResolver(
      vi.fn().mockRejectedValue(new Error('profile unavailable')),
      storage,
    );

    await expect(resolve(user)).resolves.toEqual(user);
    expect(storage.setItem).toHaveBeenCalledWith(
      'discordia.session-user',
      JSON.stringify(user),
    );
  });
});
