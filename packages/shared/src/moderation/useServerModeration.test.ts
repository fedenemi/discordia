import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  ModerationError,
  type ModerationPage,
  type ServerBan,
} from './moderation';
import { useServerModeration } from './useServerModeration';
import {
  adapterFixture,
  banResult,
  deferred,
  member,
  membershipId,
  page,
  serverId,
  session,
  userId,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});
const ready = async (result: {
  current: ReturnType<typeof useServerModeration>;
}) => waitFor(() => expect(result.current.members.loaded).toBe(true));

describe('shared member banning', () => {
  it('keeps the same mute command after an uncertain result and updates the roster', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.applyMute).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.mute.select(member));
    act(() => result.current.mute.setDuration('30'));
    await act(() => result.current.mute.submit());
    const first = vi.mocked(adapter.applyMute).mock.calls[0][1];
    expect(result.current.mute.uncertain).toBe(true);
    await act(() => result.current.mute.submit());
    expect(vi.mocked(adapter.applyMute).mock.calls[1][1]).toEqual(first);
    expect(result.current.mute.notice).toContain('Mute aplicado');
  });
  it('lifts only the retained current mute', async () => {
    const adapter = adapterFixture();
    const currentMute = {
      id: '88888888-8888-4888-8888-888888888888',
      expiresAt: '2099-01-01T00:00:00Z',
    };
    vi.mocked(adapter.list)
      .mockResolvedValueOnce({
        ...page,
        members: [{ ...member, currentMute }],
      })
      .mockResolvedValue(page);
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.mute.select(result.current.members.members[0]));
    await act(() => result.current.mute.submit());
    expect(adapter.revokeMute).toHaveBeenCalledWith(
      serverId,
      membershipId,
      currentMute.id,
      expect.any(AbortSignal),
    );
    expect(result.current.members.members[0].currentMute).toBeNull();
  });
  it('loads one named page and excludes a nameless member from selection', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    expect(result.current.members.namesError).toBe(true);
    act(() => result.current.ban.select(result.current.members.members[0]));
    expect(result.current.ban.selected).toBeNull();
  });
  it('can retry missing names without rereading the roster', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockRejectedValueOnce(new Error());
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    await act(() => result.current.members.retryNames());
    expect(result.current.members.members[0].displayName).toBe('Alex');
    expect(adapter.list).toHaveBeenCalledTimes(1);
  });
  it('serializes same-turn submission and preserves success when refresh fails', async () => {
    const adapter = adapterFixture();
    const pending = deferred<ServerBan>();
    vi.mocked(adapter.ban).mockReturnValue(pending.promise);
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    act(() => {
      void result.current.ban.submit();
      void result.current.ban.submit();
    });
    expect(adapter.ban).toHaveBeenCalledTimes(1);
    vi.mocked(adapter.list).mockRejectedValue(
      new ModerationError('service_unavailable'),
    );
    const command = vi.mocked(adapter.ban).mock.calls[0][1];
    await act(async () => pending.resolve(banResult(command)));
    await waitFor(() =>
      expect(result.current.ban.notice).toContain('está baneado'),
    );
    expect(result.current.ban.uncertain).toBe(false);
    expect(result.current.members.members).toEqual([]);
    expect(refresh).toHaveBeenCalled();
  });
  it('freezes the target, reason, and key after uncertainty and reuses the exact command', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    act(() => result.current.ban.setReason('\u0085\u001C reason \u001F'));
    await act(() => result.current.ban.submit());
    const first = vi.mocked(adapter.ban).mock.calls[0][1];
    act(() => {
      result.current.ban.setReason('changed');
      result.current.ban.cancel();
      result.current.ban.select({ ...member, userId: serverId });
    });
    expect(result.current.ban.selected?.userId).toBe(userId);
    expect(result.current.ban.reason).toBe('\u0085\u001C reason \u001F');
    await act(() => result.current.ban.submit());
    expect(vi.mocked(adapter.ban).mock.calls[1][1]).toEqual(first);
    expect(first.reason).toBe('reason');
  });
  it('does not unlock an uncertain command when current-ban lookup returns 404', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('uncertain'));
    vi.mocked(adapter.current).mockRejectedValue(
      new ModerationError('unavailable'),
    );
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    await act(() => result.current.ban.submit());
    await act(() => result.current.ban.reconcile());
    expect(result.current.ban.uncertain).toBe(true);
    expect(adapter.ban).toHaveBeenCalledTimes(1);
  });
  it('reconciles an active ban by another moderator without claiming the original write succeeded', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('uncertain'));
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    await act(() => result.current.ban.submit());
    await act(() => result.current.ban.reconcile());
    expect(result.current.ban.notice).toContain('El miembro está baneado');
    expect(result.current.ban.uncertain).toBe(false);
  });
  it('does not remove a member for a revoked command replay', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockImplementation(async (_server, input) => ({
      ...banResult(input),
      revokedAt: '2026-10-11T01:00:00Z',
      revokedBy: session.identity.userId,
    }));
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    await act(() => result.current.ban.submit());
    expect(result.current.ban.notice).toContain('ya fue revocado');
    expect(result.current.members.members).toHaveLength(1);
  });
  it('rejects invalid reasons before dispatch', async () => {
    const adapter = adapterFixture();
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    act(() => result.current.ban.setReason('x'.repeat(501)));
    await act(() => result.current.ban.submit());
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(result.current.ban.error).toContain('500');
  });
  it('invalidates accumulated pages when the access version changes', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.list)
      .mockResolvedValueOnce({ ...page, nextCursor: 'v1.next' })
      .mockResolvedValueOnce({
        ...page,
        accessVersion: '9007199254740994',
        members: [],
        nextCursor: null,
      });
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.members.loadMore());
    await waitFor(() =>
      expect(result.current.members.error?.code).toBe('conflict'),
    );
    expect(result.current.members.members).toEqual([]);
  });
  it('clears protected rows and selection on a denied roster refresh', async () => {
    const adapter = adapterFixture();
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    vi.mocked(adapter.list).mockRejectedValue(new ModerationError('forbidden'));
    await act(() => result.current.members.refresh());
    expect(result.current.members.members).toEqual([]);
    expect(result.current.ban.selected).toBeNull();
    expect(result.current.available).toBe(false);
  });
  it('preserves an uncertain intent during renewal but clears it when the login changes', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('uncertain'));
    const refresh = vi.fn();
    const { result } = renderHook(() =>
      useServerModeration(serverId, adapter, true, refresh),
    );
    await ready(result);
    act(() => result.current.ban.select(member));
    await act(() => result.current.ban.submit());
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(result.current.ban.uncertain).toBe(true);
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: userId },
      }),
    );
    expect(result.current.ban.selected).toBeNull();
    expect(result.current.ban.uncertain).toBe(false);
  });
  it('ignores old reads and aborts them after a server change', async () => {
    const adapter = adapterFixture();
    const pending = deferred<ModerationPage>();
    vi.mocked(adapter.list).mockReturnValueOnce(pending.promise);
    const refresh = vi.fn();
    const { result, rerender } = renderHook(
      ({ id }) => useServerModeration(id, adapter, true, refresh),
      { initialProps: { id: serverId } },
    );
    const oldSignal = vi.mocked(adapter.list).mock.calls[0][2];
    rerender({ id: userId });
    await act(async () => pending.resolve({ ...page, members: [] }));
    expect(oldSignal.aborted).toBe(true);
    await ready(result);
    expect(result.current.members.members).toHaveLength(1);
  });
});
