import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getSessionState,
  setAuthenticatedUser,
} from '@discordia/shared';

import { readSessionUser } from './sessionUserStorage';
import { createWebProfileUpdater } from './webProfileUpdater';

afterEach(clearActiveSession);

describe('Web profile updater', () => {
  it('updates the active and persisted presentation identity after a save', async () => {
    setAuthenticatedUser({
      email: 'alex@example.test',
      displayName: 'Alex',
    });
    const profile = {
      displayName: 'Alex Updated',
      avatarUrl: null,
      description: 'Bio',
      registeredAt: '2026-09-01T12:00:00Z',
    };
    const updater = vi.fn().mockResolvedValue(profile);
    const storage = {
      value: null as string | null,
      getItem: vi.fn(() => storage.value),
      setItem: vi.fn((_key: string, value: string) => {
        storage.value = value;
      }),
      removeItem: vi.fn(() => {
        storage.value = null;
      }),
    };
    const updateProfile = createWebProfileUpdater('https://gateway.test', {
      updater,
      storage,
    });

    await expect(updateProfile({ description: 'Bio' })).resolves.toBe(profile);
    expect(getSessionState().user).toEqual({
      email: 'alex@example.test',
      displayName: 'Alex Updated',
    });
    expect(readSessionUser(storage)).toEqual(getSessionState().user);
  });

  it('does not change identity or storage when the save fails', async () => {
    const user = { email: 'alex@example.test', displayName: 'Alex' };
    setAuthenticatedUser(user);
    const storage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    const updateProfile = createWebProfileUpdater('https://gateway.test', {
      updater: vi.fn().mockRejectedValue(new Error('offline')),
      storage,
    });

    await expect(updateProfile({ description: 'Bio' })).rejects.toThrow(
      'offline',
    );
    expect(getSessionState().user).toEqual(user);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
