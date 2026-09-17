import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetSessionUser,
  readSessionUser,
  rememberSessionUser,
  restoreSessionUser,
} from './sessionUserStorage';

const user = { email: 'user@example.test', displayName: 'User' };

beforeEach(() => sessionStorage.clear());

describe('Web session user storage', () => {
  it('retains presentation identity across a page reload without storing tokens', () => {
    rememberSessionUser(user);

    expect(readSessionUser()).toEqual(user);
    expect(sessionStorage.getItem('discordia.session-user')).not.toContain(
      'token',
    );

    forgetSessionUser();
    expect(readSessionUser()).toBeUndefined();
  });

  it('restores presentation identity only after Gateway refresh succeeds', async () => {
    rememberSessionUser(user);
    const refresh = vi.fn().mockResolvedValue(undefined);

    await expect(restoreSessionUser(refresh)).resolves.toEqual(user);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('removes stale or malformed presentation identity', async () => {
    rememberSessionUser(user);
    await expect(
      restoreSessionUser(vi.fn().mockRejectedValue(new Error('expired'))),
    ).resolves.toBeUndefined();
    expect(readSessionUser()).toBeUndefined();

    sessionStorage.setItem('discordia.session-user', '{bad json');
    expect(readSessionUser()).toBeUndefined();
    expect(sessionStorage.getItem('discordia.session-user')).toBeNull();
  });
});
