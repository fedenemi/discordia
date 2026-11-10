import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session, deferred } from '../notifications/unreadLive.test-support';
import { PublicProfileError, type PublicProfileData } from './publicProfile';
import { isMutualServersEmpty, usePublicProfile } from './usePublicProfile';

const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const profile = (userId = target): PublicProfileData => ({
  userId,
  displayName: userId === target ? 'Ada' : 'Other',
  avatarUrl: null,
  description: 'Public biography',
});
const empty = { servers: [], nextCursor: null };
const server = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  name: 'Shared',
  iconUrl: null,
};
const adapter = () => ({
  readProfile: vi.fn().mockResolvedValue(profile()),
  readMutualServers: vi.fn().mockResolvedValue(empty),
});
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('reads the primary profile before common communities and never fetches unavailable-target data', async () => {
  const reader = adapter();
  reader.readProfile.mockRejectedValue(new PublicProfileError('not_found'));
  const hook = renderHook(() => usePublicProfile(reader, target));
  await waitFor(() => expect(hook.result.current.status).toBe('unavailable'));
  expect(hook.result.current.profile).toBeNull();
  expect(reader.readMutualServers).not.toHaveBeenCalled();
});

it('clears the previous target synchronously and discards its late result', async () => {
  const pending = deferred<PublicProfileData>();
  let retired!: AbortSignal;
  const reader = adapter();
  reader.readProfile.mockImplementation((id: string, signal: AbortSignal) => {
    if (id === target) {
      retired = signal;
      return pending.promise;
    }
    return Promise.resolve(profile(other));
  });
  const hook = renderHook(({ id }) => usePublicProfile(reader, id), {
    initialProps: { id: target },
  });
  await waitFor(() => expect(reader.readProfile).toHaveBeenCalledOnce());
  hook.rerender({ id: other });
  expect(hook.result.current.profile).toBeNull();
  expect(retired.aborted).toBe(true);
  await waitFor(() => expect(hook.result.current.profile?.userId).toBe(other));
  await act(async () => pending.resolve(profile()));
  expect(hook.result.current.profile?.userId).toBe(other);
  expect(
    reader.readMutualServers.mock.calls.every((call) => call[0] === other),
  ).toBe(true);
});

it('preserves the same login across token renewal but retires rows and requests on logout', async () => {
  const reader = adapter();
  const hook = renderHook(() => usePublicProfile(reader, target));
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  act(() =>
    setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
  );
  expect(hook.result.current.profile?.userId).toBe(target);
  expect(reader.readProfile).toHaveBeenCalledOnce();
  act(clearActiveSession);
  expect(hook.result.current.profile).toBeNull();
  expect(hook.result.current.servers).toEqual([]);
});

it('keeps failed common reads distinct from empty and permits an explicit retry', async () => {
  const reader = adapter();
  reader.readMutualServers
    .mockRejectedValueOnce(new PublicProfileError('unavailable'))
    .mockResolvedValue(empty);
  const hook = renderHook(() => usePublicProfile(reader, target));
  await waitFor(() => expect(hook.result.current.serversError).toBeTruthy());
  expect(hook.result.current.status).toBe('ready');
  expect(isMutualServersEmpty(hook.result.current)).toBe(false);
  act(() => hook.result.current.retryServers());
  await waitFor(() =>
    expect(isMutualServersEmpty(hook.result.current)).toBe(true),
  );
  expect(hook.result.current.profile?.displayName).toBe('Ada');
});

it('replaces finite pages and preserves the last nonempty window at exhausted continuation', async () => {
  const reader = adapter();
  reader.readMutualServers
    .mockResolvedValueOnce({ servers: [server], nextCursor: other })
    .mockResolvedValue(empty);
  const hook = renderHook(() => usePublicProfile(reader, target));
  await waitFor(() => expect(hook.result.current.hasMore).toBe(true));
  act(() => hook.result.current.loadMore());
  await waitFor(() => expect(hook.result.current.hasMore).toBe(false));
  expect(hook.result.current.servers).toEqual([server]);
  expect(isMutualServersEmpty(hook.result.current)).toBe(false);
  expect(reader.readMutualServers.mock.calls[1].slice(0, 2)).toEqual([
    target,
    other,
  ]);
});

it('aborts in the background and refreshes fresh metadata on foreground return', async () => {
  const pending = deferred<PublicProfileData>();
  let signal!: AbortSignal;
  const reader = adapter();
  reader.readProfile
    .mockImplementationOnce((_id: string, current: AbortSignal) => {
      signal = current;
      return pending.promise;
    })
    .mockResolvedValue(profile());
  const hook = renderHook(
    ({ active }) => usePublicProfile(reader, target, active),
    { initialProps: { active: true } },
  );
  await waitFor(() => expect(reader.readProfile).toHaveBeenCalledOnce());
  hook.rerender({ active: false });
  expect(signal.aborted).toBe(true);
  expect(hook.result.current.profile).toBeNull();
  hook.rerender({ active: true });
  await waitFor(() => expect(hook.result.current.profile?.userId).toBe(target));
  await act(async () => pending.resolve(profile(other)));
  expect(hook.result.current.profile?.userId).toBe(target);
});
