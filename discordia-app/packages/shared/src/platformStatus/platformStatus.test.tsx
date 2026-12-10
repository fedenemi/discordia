import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import type { LiveGateway, LiveStatus } from '../live/liveGateway';
import { fakeLiveGateway } from '../live/liveGateway.test-support';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { session, deferred } from '../notifications/unreadLive.test-support';
import {
  platformServices,
  parsePlatformSnapshot,
  type PlatformSnapshot,
} from './contract';
import { createGatewayPlatformStatusReader } from './gateway';
import { usePlatformStatus } from './usePlatformStatus';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const snapshot: PlatformSnapshot = {
  status: 'degraded',
  active_count: 1,
  next_cursor: null,
  services: platformServices.map((id) => ({ id, name: id })),
  incidents: [
    {
      id,
      title: 'Calls delayed',
      description: 'Investigating',
      kind: 'degraded',
      services: ['communications'],
      created_at: '2026-11-11T12:00:00Z',
      resolved_at: null,
    },
  ],
};
beforeEach(() => {
  vi.useFakeTimers();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

it.each([
  { ...snapshot, status: 'operational' },
  { ...snapshot, active_count: -1 },
  { ...snapshot, next_cursor: id, incidents: [] },
  { ...snapshot, services: [] },
  { ...snapshot, incidents: [{ ...snapshot.incidents[0], services: ['bad'] }] },
  {
    ...snapshot,
    incidents: [
      { ...snapshot.incidents[0], resolved_at: '2026-11-12T00:00:00Z' },
    ],
  },
])('rejects malformed or contradictory snapshots', (value) => {
  expect(() => parsePlatformSnapshot(value)).toThrow();
});

it('reads on the live event and on return, never on a timer', async () => {
  const reader = vi.fn().mockResolvedValue(snapshot);
  const live = fakeLiveGateway();
  const hook = renderHook(({ visible }) => usePlatformStatus(reader, visible), {
    initialProps: { visible: true },
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(LiveGatewayProvider, { gateway: live.gateway, children }),
  });
  await act(async () => {});
  expect(hook.result.current.snapshot?.active_count).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(reader).toHaveBeenCalledTimes(1);

  reader.mockResolvedValue({
    ...snapshot,
    status: 'operational',
    active_count: 0,
    incidents: [],
  });
  await act(async () => live.emit('platform.status.changed'));
  expect(reader).toHaveBeenCalledTimes(2);
  expect(hook.result.current.snapshot?.active_count).toBe(0);
  await act(async () => live.resync());
  expect(reader).toHaveBeenCalledTimes(3);

  hook.rerender({ visible: false });
  await act(async () => live.emit('platform.status.changed'));
  expect(reader).toHaveBeenCalledTimes(3);
  hook.rerender({ visible: true });
  await act(async () => {});
  expect(reader).toHaveBeenCalledTimes(4);
});

it('reads once when the session socket drops, to tell a revoked session from a network cut', async () => {
  const reader = vi.fn().mockResolvedValue(snapshot);
  const listeners = new Set<() => void>();
  let status: LiveStatus = 'ready';
  const gateway: LiveGateway = {
    start: () => () => undefined,
    status: () => status,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvent: () => () => undefined,
    onResync: () => () => undefined,
  };
  const become = (next: LiveStatus) =>
    act(async () => {
      status = next;
      listeners.forEach((listener) => listener());
    });
  renderHook(() => usePlatformStatus(reader, true), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(LiveGatewayProvider, { gateway, children }),
  });
  await act(async () => {});
  expect(reader).toHaveBeenCalledTimes(1);

  await become('reconnecting');
  expect(reader).toHaveBeenCalledTimes(2);
  // Later attempts of the same outage are not new drops.
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(reader).toHaveBeenCalledTimes(2);

  await become('ready');
  expect(reader).toHaveBeenCalledTimes(2);
  await become('reconnecting');
  expect(reader).toHaveBeenCalledTimes(3);
});

it('retries a failed read with backoff and stops once it succeeds', async () => {
  const reader = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(snapshot);
  const hook = renderHook(() => usePlatformStatus(reader, true));
  await act(async () => {});
  expect(hook.result.current.failed).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1_999));
  expect(reader).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(reader).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(reader).toHaveBeenCalledTimes(3);
  expect(hook.result.current.failed).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(reader).toHaveBeenCalledTimes(3);
});

it('does not overlap reads, discards a former login response and clears on logout', async () => {
  const pending = deferred<PlatformSnapshot>();
  const reader = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(snapshot);
  const hook = renderHook(() => usePlatformStatus(reader, true));
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(reader).toHaveBeenCalledOnce();
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'next-login' },
    }),
  );
  const current = hook.result.current.snapshot;
  await act(async () =>
    pending.resolve({
      ...snapshot,
      status: 'operational',
      active_count: 0,
      incidents: [],
    }),
  );
  expect(hook.result.current.snapshot).toBe(current);
  expect(reader.mock.calls[0][1].aborted).toBe(true);
  await act(async () => clearActiveSession());
  expect(hook.result.current.authenticated).toBe(false);
  expect(hook.result.current.snapshot).toBeUndefined();
});

it('retains stale notices on outage and recovers without clearing credentials', async () => {
  const reader = vi
    .fn()
    .mockResolvedValueOnce(snapshot)
    .mockRejectedValue(new Error('offline'));
  const hook = renderHook(() => usePlatformStatus(reader, true));
  await act(async () => {});
  act(() => hook.result.current.refresh());
  await act(async () => {});
  expect(hook.result.current.failed).toBe(true);
  expect(hook.result.current.stale).toBe(true);
  expect(hook.result.current.snapshot).toEqual(snapshot);
  expect(getActiveSession()).toBe(session);
  reader.mockResolvedValue(snapshot);
  act(() => hook.result.current.refresh());
  await act(async () => {});
  expect(hook.result.current.failed).toBe(false);
});

it('uses the Gateway bearer boundary and rejects malformed success, auth failure and timeout', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(snapshot)));
  const reader = createGatewayPlatformStatusReader(
    'https://gateway.test/',
    fetcher,
  );
  await expect(reader(null, new AbortController().signal)).resolves.toEqual(
    snapshot,
  );
  expect(fetcher).toHaveBeenCalledWith(
    'https://gateway.test/api/v1/platform-status',
    expect.objectContaining({
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'application/json',
      },
    }),
  );
  fetcher.mockResolvedValue(new Response('{}', { status: 401 }));
  await expect(reader(null, new AbortController().signal)).rejects.toThrow();
  expect(getActiveSession()).toBe(session);
  fetcher.mockResolvedValue(new Response('{}'));
  await expect(reader(null, new AbortController().signal)).rejects.toThrow();
  fetcher.mockReturnValue(new Promise(() => {}));
  const pending = reader(null, new AbortController().signal);
  const rejected = expect(pending).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(8000);
  await rejected;
});

it('keeps pagination independent from the aggregate state and resets it for a new login', async () => {
  const reader = vi
    .fn()
    .mockResolvedValue({ ...snapshot, next_cursor: id, active_count: 2 });
  const hook = renderHook(() => usePlatformStatus(reader, true));
  await act(async () => {});
  reader.mockResolvedValue(snapshot);
  act(() => hook.result.current.next());
  await act(async () => {});
  expect(reader).toHaveBeenLastCalledWith(id, expect.any(AbortSignal));
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'second' },
    }),
  );
  expect(hook.result.current.cursor).toBeNull();
});
