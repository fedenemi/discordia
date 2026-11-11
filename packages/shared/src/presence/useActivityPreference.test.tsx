import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { deferred, id, login } from '../directMessages/fixtures.test-support';
import { GatewayProfileError } from '../profile/gatewayProfile';
import type { OwnProfile, ProfileUpdater } from '../profile/profile';
import { useActivityPreference } from './useActivityPreference';

const profile: OwnProfile = {
  displayName: 'Member',
  avatarUrl: null,
  description: null,
  registeredAt: null,
  activityPreference: 'automatic',
};
beforeEach(() => {
  login();
  setAuthenticatedUser({ displayName: 'Member', email: 'member@example.test' });
});
afterEach(() => clearActiveSession());
it('reads and saves only the preference, blocks duplicate writes and waits for confirmation', async () => {
  const pending = deferred<OwnProfile>();
  const reader = vi.fn(async () => profile);
  const updater = vi.fn(() => pending.promise);
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.preference).toBe('automatic'));
  let saving!: Promise<void>;
  act(() => {
    saving = hook.result.current.save('invisible');
    void hook.result.current.save('do_not_disturb');
  });
  expect(updater).toHaveBeenCalledExactlyOnceWith({
    activityPreference: 'invisible',
  });
  expect(hook.result.current.preference).toBe('automatic');
  await act(async () => {
    pending.resolve({ ...profile, activityPreference: 'invisible' });
    await saving;
  });
  expect(hook.result.current.preference).toBe('invisible');
});
it('reconciles an ambiguous committed save without replaying the PATCH', async () => {
  const reader = vi
    .fn()
    .mockResolvedValueOnce(profile)
    .mockResolvedValue({ ...profile, activityPreference: 'do_not_disturb' });
  const updater = vi
    .fn()
    .mockRejectedValue(new GatewayProfileError('network_error', 'safe'));
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await act(async () => hook.result.current.save('do_not_disturb'));
  expect(hook.result.current.preference).toBe('do_not_disturb');
  expect(hook.result.current.uncertain).toBe(false);
  expect(updater).toHaveBeenCalledOnce();
});
it('blocks writes after failed recovery until an explicit refresh succeeds', async () => {
  const reader = vi
    .fn()
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(profile);
  const updater = vi.fn().mockRejectedValue(new Error('timeout'));
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await act(async () => hook.result.current.save('invisible'));
  expect(hook.result.current.uncertain).toBe(true);
  await act(async () => hook.result.current.save('do_not_disturb'));
  expect(updater).toHaveBeenCalledOnce();
  await act(async () => hook.result.current.refresh());
  expect(hook.result.current.uncertain).toBe(false);
  expect(hook.result.current.preference).toBe('automatic');
});
it('preserves confirmed preferences on explicit rejection and refuses invalid or unchanged values', async () => {
  const reader = vi.fn(async () => profile);
  const updater: ProfileUpdater = vi
    .fn()
    .mockRejectedValue(new GatewayProfileError('invalid_profile', 'safe'));
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await act(async () => hook.result.current.save('automatic'));
  expect(updater).not.toHaveBeenCalled();
  await act(async () => hook.result.current.save('invisible'));
  expect(hook.result.current.preference).toBe('automatic');
  expect(hook.result.current.error).toBeTruthy();
  expect(reader).toHaveBeenCalledOnce();
});
it('does not invent an automatic preference for an older backend', async () => {
  const reader = vi.fn(async () => ({
    ...profile,
    activityPreference: undefined,
  }));
  const updater = vi.fn();
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.preference).toBeUndefined();
  expect(hook.result.current.error).toBeTruthy();
  await act(async () => hook.result.current.save('invisible'));
  expect(updater).not.toHaveBeenCalled();
});
it('discards late saves from a replaced login', async () => {
  const pending = deferred<OwnProfile>();
  const reader = vi.fn(async () => profile);
  const updater = vi.fn(() => pending.promise);
  const hook = renderHook(() => useActivityPreference(reader, updater));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  let saving!: Promise<void>;
  act(() => {
    saving = hook.result.current.save('invisible');
  });
  act(() => login(id(8), id(9)));
  await waitFor(() => expect(reader).toHaveBeenCalledTimes(2));
  await act(async () => {
    pending.resolve({ ...profile, activityPreference: 'invisible' });
    await saving;
  });
  expect(hook.result.current.preference).toBe('automatic');
});
