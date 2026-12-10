import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, type PropsWithChildren } from 'react';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { NotificationSessionProvider } from './notificationSession';
import {
  liveHarness,
  serverId,
  otherServerId,
  session,
  snapshot,
} from './unreadLive.test-support';
import { UnreadError, type UnreadAdapter } from './unread';
import { useServerUnreadSnapshots } from './useUnread';

afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared unread consumers (T3 / AC1–4)', () => {
  it('shares one live owner across consumers and retains scopes when one route leaves', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: UnreadAdapter = {
      readServer: vi.fn(async (id) => snapshot(id)),
    };
    function wrapper({ children }: PropsWithChildren) {
      return createElement(NotificationSessionProvider, {
        adapter,
        liveAdapter: live.adapter,
        children,
      });
    }
    const { result, rerender, unmount } = renderHook(
      ({ ids }) => ({
        list: useServerUnreadSnapshots(ids, adapter),
        detail: useServerUnreadSnapshots([serverId], adapter),
      }),
      { initialProps: { ids: [serverId, otherServerId] }, wrapper },
    );
    expect(adapter.readServer).not.toHaveBeenCalled();
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await waitFor(() =>
      expect(Object.keys(result.current.list.snapshots)).toHaveLength(2),
    );
    expect(adapter.readServer).toHaveBeenCalledTimes(2);
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    rerender({ ids: [otherServerId] });
    await act(async () => live.invalidate('1', serverId));
    await waitFor(() => expect(adapter.readServer).toHaveBeenCalledTimes(3));
    expect(result.current.detail.snapshots[serverId]).toEqual(snapshot());
    expect(live.attempts[0].connection.close).not.toHaveBeenCalled();
    unmount();
    expect(live.attempts[0].signal.aborted).toBe(true);
  });

  it('updates consumers automatically from the live invalidation without retry or rerender', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: UnreadAdapter = {
      readServer: vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot())
        .mockResolvedValue(snapshot(serverId, true)),
    };
    function wrapper({ children }: PropsWithChildren) {
      return createElement(NotificationSessionProvider, {
        adapter,
        liveAdapter: live.adapter,
        children,
      });
    }
    const { result } = renderHook(
      () => useServerUnreadSnapshots([serverId], adapter),
      { wrapper },
    );
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await waitFor(() =>
      expect(result.current.snapshots[serverId]?.hasUnread).toBe(false),
    );
    await act(async () => live.invalidate('1'));
    await waitFor(() =>
      expect(result.current.snapshots[serverId]?.hasUnread).toBe(true),
    );
    expect(adapter.readServer).toHaveBeenCalledTimes(2);
  });
});

describe('unread snapshot state', () => {
  it('refreshes snapshots after mark-all, including a partial failure', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: 'server-1',
        hasUnread: true,
        unreadChannelIds: ['channel-1'],
      })
      .mockResolvedValueOnce({
        serverId: 'server-1',
        hasUnread: false,
        unreadChannelIds: [],
      });
    const markAll = vi.fn(async () => {
      throw new UnreadError('service_unavailable');
    });
    const adapter: UnreadAdapter = { readServer, markAll };
    const { result } = renderHook(() =>
      useServerUnreadSnapshots(['server-1'], adapter),
    );
    await waitFor(() =>
      expect(result.current.snapshots['server-1']?.hasUnread).toBe(true),
    );
    await act(async () => result.current.markAll());
    await waitFor(() =>
      expect(result.current.snapshots['server-1']?.hasUnread).toBe(false),
    );
    expect(result.current.markAllError).toContain('no está disponible');
    expect(readServer).toHaveBeenCalledTimes(2);
  });

  it('loads all visible servers and keeps successful partial content', async () => {
    const adapter: UnreadAdapter = {
      readServer: vi.fn(async (id) => {
        if (id === 'server-2') throw new UnreadError('service_unavailable');
        return {
          serverId: id,
          hasUnread: true,
          unreadChannelIds: ['channel-1'],
        };
      }),
    };
    const { result } = renderHook(() =>
      useServerUnreadSnapshots(['server-1', 'server-2'], adapter),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.snapshots['server-1']?.hasUnread).toBe(true);
    expect(result.current.snapshots['server-2']).toBeUndefined();
    expect(result.current.error).toContain('no está disponible');
  });

  it('retries a failed snapshot and clears the error', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockRejectedValueOnce(new UnreadError('network_error'))
      .mockResolvedValue({
        serverId: 'server-1',
        hasUnread: false,
        unreadChannelIds: [],
      });
    const adapter: UnreadAdapter = { readServer };
    const { result } = renderHook(() =>
      useServerUnreadSnapshots(['server-1'], adapter),
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    act(() => result.current.retry());
    await waitFor(() =>
      expect(result.current.snapshots['server-1']?.hasUnread).toBe(false),
    );
    expect(result.current.error).toBe('');
    expect(readServer).toHaveBeenCalledTimes(2);
  });

  it('removes an old indicator when a later read loses server access', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: 'server-1',
        hasUnread: true,
        unreadChannelIds: ['channel-1'],
      })
      .mockRejectedValueOnce(new UnreadError('unavailable'));
    const adapter: UnreadAdapter = { readServer };
    const { result } = renderHook(() =>
      useServerUnreadSnapshots(['server-1'], adapter),
    );
    await waitFor(() =>
      expect(result.current.snapshots['server-1']?.hasUnread).toBe(true),
    );
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.snapshots['server-1']).toBeUndefined();
  });

  it('cancels reads when the consumer leaves', async () => {
    let receivedSignal: AbortSignal | undefined;
    const adapter: UnreadAdapter = {
      readServer: vi.fn<UnreadAdapter['readServer']>((_id, signal) => {
        receivedSignal = signal;
        return new Promise(() => undefined);
      }),
    };
    const { unmount } = renderHook(() =>
      useServerUnreadSnapshots(['server-1'], adapter),
    );
    unmount();
    expect(receivedSignal?.aborted).toBe(true);
  });
});
