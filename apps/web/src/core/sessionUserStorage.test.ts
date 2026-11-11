import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewaySessionError } from '@discordia/shared';
import {
  forgetSessionUser,
  readSessionUser,
  rememberSessionUser,
  restoreSessionUser,
} from './sessionUserStorage';

const user = { email: 'user@example.test', displayName: 'User' };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe('Web session user storage', () => {
  it('retains presentation identity across a page reload without storing tokens', () => {
    rememberSessionUser(user);

    expect(readSessionUser()).toEqual(user);
    expect(localStorage.getItem('discordia.session-user')).not.toContain(
      'token',
    );

    forgetSessionUser();
    expect(readSessionUser()).toBeUndefined();
  });

  it('restores a new invitation tab with empty tab storage only after cookie validation', async () => {
    rememberSessionUser(user);
    sessionStorage.clear();
    const refresh = vi.fn().mockResolvedValue(undefined);

    await expect(restoreSessionUser(refresh)).resolves.toEqual(user);
    expect(refresh).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(0);
    expect(JSON.parse(localStorage.getItem('discordia.session-user')!)).toEqual(
      user,
    );
  });

  it('migrates a legacy tab label after successful cookie refresh and clears it on logout', async () => {
    sessionStorage.setItem('discordia.session-user', JSON.stringify(user));

    await expect(
      restoreSessionUser(vi.fn().mockResolvedValue(undefined)),
    ).resolves.toEqual(user);
    expect(localStorage.getItem('discordia.session-user')).toBe(
      JSON.stringify(user),
    );
    expect(sessionStorage.getItem('discordia.session-user')).toBeNull();

    sessionStorage.setItem('discordia.session-user', JSON.stringify(user));
    forgetSessionUser();
    expect(localStorage.getItem('discordia.session-user')).toBeNull();
    expect(sessionStorage.getItem('discordia.session-user')).toBeNull();
  });

  it('does not restore shared or legacy presentation labels after cookie rejection', async () => {
    rememberSessionUser(user);
    sessionStorage.setItem('discordia.session-user', JSON.stringify(user));

    await expect(
      restoreSessionUser(
        vi
          .fn()
          .mockRejectedValue(
            new GatewaySessionError('invalid_credentials', 'expired'),
          ),
      ),
    ).resolves.toBeUndefined();
    expect(localStorage.getItem('discordia.session-user')).toBeNull();
    expect(sessionStorage.getItem('discordia.session-user')).toBeNull();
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
      restoreSessionUser(
        vi
          .fn()
          .mockRejectedValue(
            new GatewaySessionError('invalid_credentials', 'expired'),
          ),
      ),
    ).resolves.toBeUndefined();
    expect(readSessionUser()).toBeUndefined();

    localStorage.setItem('discordia.session-user', '{bad json');
    expect(readSessionUser()).toBeUndefined();
    expect(localStorage.getItem('discordia.session-user')).toBeNull();
  });
});
