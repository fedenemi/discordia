import {
  clearActiveSession,
  getSessionState,
  setActiveSession,
  setAuthenticatedUser,
  type AuthenticatedSession,
  type OwnProfile,
} from '@discordia/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProfileAwareRestore } from './restore';

const session: AuthenticatedSession = {
  accessToken: 'a.b.c',
  tokenType: 'Bearer',
  accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  identity: { userId: 'user-1', sessionId: 'session-1', isStaff: false },
};
const profile = { displayName: 'Ana' } as OwnProfile;
const refresh = async () => setActiveSession(session);

afterEach(() => clearActiveSession());

describe('profile-aware restore', () => {
  it('names the restored session from the profile', async () => {
    await createProfileAwareRestore(refresh, async () => profile)();
    expect(getSessionState().user).toEqual({ email: '', displayName: 'Ana' });
  });

  it('keeps the session when the profile cannot be read', async () => {
    const restore = createProfileAwareRestore(refresh, async () => {
      throw new Error('profile unavailable');
    });
    await restore();
    expect(getSessionState().session).toBeDefined();
    expect(getSessionState().user).toBeUndefined();
  });

  it('skips the read when the user is already known and rejects with refresh', async () => {
    const reader = vi.fn(async () => profile);
    setActiveSession(session);
    setAuthenticatedUser({ email: 'ana@example.com', displayName: 'Ana P' });
    await createProfileAwareRestore(refresh, reader)();
    expect(reader).not.toHaveBeenCalled();

    const failing = createProfileAwareRestore(async () => {
      throw new Error('no saved login');
    }, reader);
    await expect(failing()).rejects.toThrow('no saved login');
  });
});
