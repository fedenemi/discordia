import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { ModerationError } from './moderation';
import { useServerModeration } from './useServerModeration';
import {
  adapterFixture,
  deferred,
  member,
  membershipId,
  page,
  serverId,
  session,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

async function show(adapter = adapterFixture()) {
  const refresh = vi.fn();
  const view = renderHook(
    ({ id, transport, enabled }) =>
      useServerModeration(id, transport, enabled, refresh),
    { initialProps: { id: serverId, transport: adapter, enabled: true } },
  );
  await waitFor(() => expect(view.result.current.members.loaded).toBe(true));
  return { ...view, adapter, refresh };
}

it('requires explicit confirmation, cancels without dispatch and removes only the incarnation', async () => {
  const { result, adapter, refresh } = await show();
  act(() => result.current.kick.select(member));
  expect(adapter.kick).not.toHaveBeenCalled();
  act(() => result.current.kick.cancel());
  expect(result.current.kick.selected).toBeNull();
  act(() => result.current.kick.select(member));
  vi.mocked(adapter.list).mockResolvedValue({ ...page, members: [] });
  await act(() => result.current.kick.submit());
  expect(adapter.kick).toHaveBeenCalledExactlyOnceWith(
    serverId,
    membershipId,
    expect.any(AbortSignal),
  );
  expect(result.current.kick.notice).toContain('expulsado');
  expect(result.current.members.members).toHaveLength(0);
  expect(refresh).toHaveBeenCalled();
  expect(adapter.ban).not.toHaveBeenCalled();
});

it('retains an uncertain exact target and retries only explicitly after token renewal', async () => {
  const { result, adapter } = await show();
  vi.mocked(adapter.kick!).mockRejectedValueOnce(
    new ModerationError('uncertain'),
  );
  act(() => result.current.kick.select(member));
  await act(() => result.current.kick.submit());
  expect(result.current.kick.uncertain).toBe(true);
  act(() => {
    result.current.kick.cancel();
    result.current.kick.select({
      ...member,
      membershipId: session.identity.sessionId,
    });
    result.current.ban.select(member);
    result.current.mute.select(member);
    setActiveSession({ ...session, accessToken: 'rotated' });
  });
  expect(result.current.kick.selected?.membershipId).toBe(membershipId);
  expect(result.current.ban.selected).toBeNull();
  expect(result.current.mute.selected).toBeNull();
  expect(adapter.kick).toHaveBeenCalledTimes(1);
  await act(() => result.current.kick.submit());
  expect(vi.mocked(adapter.kick!).mock.calls[1][1]).toBe(membershipId);
  expect(result.current.kick.uncertain).toBe(false);
});

it('serializes same-turn kick and mixed commands while awaiting the exact target', async () => {
  const { result, adapter } = await show();
  const pending = deferred<void>();
  vi.mocked(adapter.kick!).mockReturnValue(pending.promise);
  act(() => {
    result.current.kick.select(member);
    void result.current.kick.submit();
    void result.current.kick.submit();
    result.current.ban.select(member);
    void result.current.ban.submit();
  });
  expect(adapter.kick).toHaveBeenCalledTimes(1);
  expect(adapter.ban).not.toHaveBeenCalled();
  await act(async () => pending.resolve());
});

it.each(['server', 'adapter', 'disabled', 'login'])(
  'retires an in-flight kick after a %s scope change',
  async (change) => {
    const { result, adapter, rerender, refresh } = await show();
    const pending = deferred<void>();
    vi.mocked(adapter.kick!).mockReturnValue(pending.promise);
    act(() => result.current.kick.select(member));
    act(() => void result.current.kick.submit());
    if (change === 'login') {
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: membershipId },
        }),
      );
    } else {
      rerender({
        id: change === 'server' ? membershipId : serverId,
        transport: change === 'adapter' ? adapterFixture() : adapter,
        enabled: change !== 'disabled',
      });
    }
    await act(async () => pending.resolve());
    expect(result.current.kick.selected).toBeNull();
    expect(result.current.kick.notice).toBe('');
    expect(refresh).not.toHaveBeenCalled();
  },
);

it('keeps confirmed success when roster refresh fails', async () => {
  const { result, adapter } = await show();
  act(() => result.current.kick.select(member));
  vi.mocked(adapter.list).mockRejectedValue(
    new ModerationError('service_unavailable'),
  );
  await act(() => result.current.kick.submit());
  expect(result.current.kick.notice).toContain('expulsado');
  expect(result.current.kick.uncertain).toBe(false);
  expect(result.current.members.members).toHaveLength(0);
});

it('does not remove a newly observed rejoin after an older kick acknowledgement', async () => {
  const { result, adapter } = await show();
  const pending = deferred<void>();
  vi.mocked(adapter.kick!).mockReturnValue(pending.promise);
  act(() => result.current.kick.select(member));
  act(() => void result.current.kick.submit());
  const replacement = { ...member, membershipId: session.identity.sessionId };
  vi.mocked(adapter.list).mockResolvedValue({
    ...page,
    members: [replacement],
  });
  await act(() => result.current.members.refresh());
  vi.mocked(adapter.list).mockRejectedValue(
    new ModerationError('service_unavailable'),
  );
  await act(async () => pending.resolve());
  expect(result.current.members.members[0]?.membershipId).toBe(
    replacement.membershipId,
  );
});

it('rechecks authority after a definite denial and permits a new selection', async () => {
  const { result, adapter, refresh } = await show();
  vi.mocked(adapter.kick!).mockRejectedValue(new ModerationError('forbidden'));
  act(() => result.current.kick.select(member));
  await act(() => result.current.kick.submit());
  expect(result.current.kick.uncertain).toBe(false);
  expect(result.current.kick.error).toContain('permiso');
  expect(refresh).toHaveBeenCalled();
  act(() => result.current.kick.cancel());
  act(() => result.current.ban.select(member));
  expect(result.current.ban.selected).toEqual(member);
});

it('does not select self, an unnamed member or an unsupported adapter', async () => {
  const { result, rerender, adapter } = await show();
  act(() =>
    result.current.kick.select({ ...member, userId: session.identity.userId }),
  );
  act(() => result.current.kick.select({ ...member, displayName: undefined }));
  expect(result.current.kick.selected).toBeNull();
  rerender({
    id: serverId,
    transport: { ...adapter, kick: undefined },
    enabled: true,
  });
  act(() => result.current.kick.select(member));
  expect(result.current.kick.selected).toBeNull();
});
