import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { readMockProfile, type OwnProfile } from './profile';
import { useOwnProfile } from './useOwnProfile';

const user = { email: 'test@example.test', displayName: 'Test user' };
const profile: OwnProfile = {
  displayName: user.displayName,
  avatarUrl: null,
  description: null,
  registeredAt: null,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

describe('own profile lifecycle', () => {
  it('loads a profile and recovers from an error on retry', async () => {
    const reader = vi
      .fn()
      .mockRejectedValueOnce(new Error('private service details'))
      .mockResolvedValueOnce(profile);
    const { result } = renderHook(() => useOwnProfile(reader));
    expect(result.current.state.status).toBe('loading');
    await waitFor(() => expect(result.current.state.status).toBe('error'));
    act(() => result.current.retry());
    expect(result.current.state.status).toBe('loading');
    await waitFor(() =>
      expect(result.current.state).toEqual({ status: 'ready', profile }),
    );
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('discards an old user response even when it arrives after the new profile', async () => {
    const old = deferred<OwnProfile>();
    const next = { ...user, email: 'next@example.test', displayName: 'Next' };
    const reader = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ...profile, displayName: next.displayName });
    const { result } = renderHook(() => useOwnProfile(reader));
    act(() => setAuthenticatedUser(next));
    await waitFor(() =>
      expect(result.current.state).toEqual({
        status: 'ready',
        profile: { ...profile, displayName: 'Next' },
      }),
    );
    await act(async () => {
      old.resolve(profile);
      await old.promise;
    });
    expect(result.current.state).toEqual({
      status: 'ready',
      profile: { ...profile, displayName: 'Next' },
    });
  });

  it('keeps authoritative profile data when only presentation identity changes', async () => {
    const reader = vi.fn().mockResolvedValue(profile);
    const { result } = renderHook(() => useOwnProfile(reader));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));

    act(() =>
      setAuthenticatedUser({ ...user, displayName: 'Updated presentation' }),
    );

    expect(result.current.state).toEqual({ status: 'ready', profile });
    expect(reader).toHaveBeenCalledOnce();
  });

  it('clears loaded data on logout and ignores a late error after logout', async () => {
    const late = deferred<OwnProfile>();
    const reader = vi
      .fn()
      .mockResolvedValueOnce(profile)
      .mockReturnValueOnce(late.promise);
    const { result } = renderHook(() => useOwnProfile(reader));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    act(() => result.current.retry());
    act(clearActiveSession);
    await act(async () => {
      late.reject(new Error('late'));
      await late.promise.catch(() => {});
    });
    expect(result.current.state).toEqual({ status: 'loading' });
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('does not publish an unfinished read after leaving the screen', async () => {
    const old = deferred<OwnProfile>();
    const reader = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(profile);
    const first = renderHook(() => useOwnProfile(reader));
    first.unmount();
    const second = renderHook(() => useOwnProfile(reader));
    await waitFor(() =>
      expect(second.result.current.state.status).toBe('ready'),
    );
    await act(async () => {
      old.resolve({ ...profile, displayName: 'Stale' });
      await old.promise;
    });
    expect(second.result.current.state).toEqual({ status: 'ready', profile });
  });

  it('uses the current identity in the stateless sample', async () => {
    vi.useFakeTimers();
    const pending = readMockProfile(user);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({
      displayName: 'Test user',
      registeredAt: '2026-09-01',
    });
  });
});
