import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getSessionState,
  setAuthenticatedUser,
} from '@discordia/shared';

import { createMobileProfileUpdater } from './createMobileProfileUpdater';

vi.mock('expo-secure-store', () => ({}));

afterEach(clearActiveSession);

describe('Mobile profile updater', () => {
  it('updates active and persisted presentation identity after a save', async () => {
    setAuthenticatedUser({ email: 'alex@example.test', displayName: 'Alex' });
    const profile = {
      displayName: 'Alex Updated',
      avatarUrl: null,
      description: 'Bio',
      registeredAt: '2026-09-01T12:00:00Z',
    };
    const stored = {
      user: { email: 'alex@example.test', displayName: 'Alex' },
      refreshToken: 'refresh-token',
    };
    const storage = {
      clear: vi.fn(),
      read: vi.fn().mockResolvedValue(stored),
      write: vi.fn().mockResolvedValue(undefined),
    };
    const updateProfile = createMobileProfileUpdater('https://gateway.test', {
      updater: vi.fn().mockResolvedValue(profile),
      storage,
    });

    await expect(updateProfile({ description: 'Bio' })).resolves.toBe(profile);
    expect(getSessionState().user?.displayName).toBe('Alex Updated');
    expect(storage.write).toHaveBeenCalledWith({
      ...stored,
      user: { email: 'alex@example.test', displayName: 'Alex Updated' },
    });
  });

  it('keeps the successful server result when local persistence fails', async () => {
    setAuthenticatedUser({ email: 'alex@example.test', displayName: 'Alex' });
    const profile = {
      displayName: 'Saved remotely',
      avatarUrl: null,
      description: null,
      registeredAt: null,
    };
    const storage = {
      clear: vi.fn(),
      read: vi.fn().mockRejectedValue(new Error('secure store unavailable')),
      write: vi.fn(),
    };
    const updateProfile = createMobileProfileUpdater('https://gateway.test', {
      updater: vi.fn().mockResolvedValue(profile),
      storage,
    });

    await expect(updateProfile({ displayName: 'Saved remotely' })).resolves.toBe(profile);
    expect(getSessionState().user?.displayName).toBe('Saved remotely');
  });
});
