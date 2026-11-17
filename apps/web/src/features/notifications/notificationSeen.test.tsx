import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LiveGatewayProvider,
  setActiveSession,
  clearActiveSession,
  type LiveGateway,
} from '@discordia/shared';
import { session } from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { useNotificationSeen, useHistoryRefresh } from './notificationSeen';
const first = {
  kind: 'mention' as const,
  id: 'one',
  serverId: 'server',
  channelId: 'channel',
  sequence: '1',
  createdAt: '2026-11-13T12:00:00.000001Z',
};
const model = (items = [first]) => ({
  items,
  loading: false,
  error: null,
  hasMore: false,
  refresh: vi.fn(),
  loadMore: vi.fn(),
});
beforeEach(() => {
  sessionStorage.clear();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  sessionStorage.clear();
});
it('clears the dot on viewing, detects a same-time new entry and preserves channel read state', async () => {
  const value = model();
  const hook = renderHook(({ viewing, m }) => useNotificationSeen(m, viewing), {
    initialProps: { viewing: false, m: value },
  });
  expect(hook.result.current).toBe(true);
  hook.rerender({ viewing: true, m: value });
  await waitFor(() => expect(hook.result.current).toBe(false));
  hook.rerender({ viewing: false, m: model([{ ...first, id: 'two' }]) });
  expect(hook.result.current).toBe(true);
  expect(value.refresh).not.toHaveBeenCalled();
  expect(value.loadMore).not.toHaveBeenCalled();
});
it('does not move the viewed position backwards when loading an older page', async () => {
  const hook = renderHook(({ m }) => useNotificationSeen(m, true), {
    initialProps: { m: model() },
  });
  await waitFor(() => expect(hook.result.current).toBe(false));
  hook.rerender({
    m: model([{ ...first, createdAt: '2026-11-12T12:00:00Z' }]),
  });
  hook.rerender({ m: model() });
  expect(hook.result.current).toBe(false);
});
it('keeps the last confirmed dot during refresh and isolates another login', () => {
  const hook = renderHook(({ m }) => useNotificationSeen(m), {
    initialProps: { m: model() },
  });
  expect(hook.result.current).toBe(true);
  hook.rerender({ m: { ...model([]), loading: true } });
  expect(hook.result.current).toBe(true);
  act(() => clearActiveSession());
  expect(hook.result.current).toBe(false);
});

it('refreshes on the live event, never on a timer, and not while older pages are open', () => {
  vi.useFakeTimers();
  const value = model();
  const handlers = new Set<(dispatch: unknown) => void>();
  const gateway = {
    start: () => () => undefined,
    status: () => 'live',
    onStatus: () => () => undefined,
    onEvent(event: string, handler: (dispatch: unknown) => void) {
      if (event === 'notification.history.changed') handlers.add(handler);
      return () => handlers.delete(handler);
    },
    onResync: () => () => undefined,
  } as unknown as LiveGateway;
  const announce = () =>
    act(() =>
      handlers.forEach((handler) =>
        handler({ event: 'notification.history.changed', data: {} }),
      ),
    );
  const hook = renderHook(({ enabled }) => useHistoryRefresh(value, enabled), {
    initialProps: { enabled: false },
    wrapper: ({ children }: { children: ReactNode }) => (
      <LiveGatewayProvider gateway={gateway}>{children}</LiveGatewayProvider>
    ),
  });
  announce();
  expect(value.refresh).not.toHaveBeenCalled();
  hook.rerender({ enabled: true });
  act(() => vi.advanceTimersByTime(600000));
  expect(value.refresh).not.toHaveBeenCalled();
  announce();
  expect(value.refresh).toHaveBeenCalledOnce();
  hook.unmount();
  vi.useRealTimers();
});
