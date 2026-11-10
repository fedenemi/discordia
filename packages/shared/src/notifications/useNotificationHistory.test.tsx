import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session, deferred } from './unreadLive.test-support';
import {
  isNotificationHistoryEmpty,
  useNotificationHistory,
} from './useNotificationHistory';
import type { NotificationHistorySourcePage } from './notificationHistory';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const empty = { items: [], nextCursor: null, lookbackDays: 30 };
const item = {
  kind: 'mention' as const,
  id: '10000000-0000-4000-8000-000000000001',
  serverId: '10000000-0000-4000-8000-000000000002',
  channelId: '10000000-0000-4000-8000-000000000003',
  sequence: '1',
  createdAt: '2026-11-09T12:00:00Z',
};

it('retires pending reads and rows synchronously across login replacement', async () => {
  const pending = deferred<NotificationHistorySourcePage>();
  let firstSignal!: AbortSignal;
  const adapter = {
    readMentions: vi
      .fn()
      .mockImplementationOnce((_cursor, signal) => {
        firstSignal = signal;
        return pending.promise;
      })
      .mockResolvedValue(empty),
    readDirect: vi.fn().mockResolvedValue(empty),
  };
  const hook = renderHook(() => useNotificationHistory(adapter));
  await waitFor(() => expect(adapter.readMentions).toHaveBeenCalledOnce());
  act(() =>
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        sessionId: '13000000-0000-4000-8000-000000000002',
      },
    }),
  );
  expect(hook.result.current.items).toEqual([]);
  expect(firstSignal.aborted).toBe(true);
  await act(async () => pending.resolve({ ...empty, items: [item] }));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.items).toEqual([]);
});

it('exposes a source failure as an error and refresh replaces it with a confirmed empty result', async () => {
  const adapter = {
    readMentions: vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(empty),
    readDirect: vi.fn().mockResolvedValue(empty),
  };
  const hook = renderHook(() => useNotificationHistory(adapter));
  await waitFor(() => expect(hook.result.current.error).toBeTruthy());
  act(() => {
    void hook.result.current.refresh();
  });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.items).toEqual([]);
  expect(hook.result.current.hasMore).toBe(false);
});

it('aborts reads when the view is backgrounded', async () => {
  let signal!: AbortSignal;
  const adapter = {
    readMentions: vi.fn((_cursor: string | null, next: AbortSignal) => {
      signal = next;
      return new Promise<NotificationHistorySourcePage>(() => {});
    }),
    readDirect: vi.fn().mockResolvedValue(empty),
  };
  const hook = renderHook(
    ({ active }) => useNotificationHistory(adapter, active),
    { initialProps: { active: true } },
  );
  await waitFor(() => expect(adapter.readMentions).toHaveBeenCalledOnce());
  hook.rerender({ active: false });
  expect(signal.aborted).toBe(true);
  expect(isNotificationHistoryEmpty(hook.result.current)).toBe(false);
});
