import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session } from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { useServerDetail } from './hooks';
import { ServerError, type ServerDetail } from './servers';
import type { NavigationLiveListener } from './navigationLive';

const populated: ServerDetail = {
  id: 'server',
  name: 'Community',
  ownerMembershipId: '00000000-0000-4000-8000-000000000001',
  orderVersion: '1',
  categories: [],
  channels: [
    { id: 'text', name: 'general', kind: 'text', position: 0, version: 1 },
  ],
};
const empty = { ...populated, channels: [] };
beforeEach(() => {
  vi.useFakeTimers();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function harness() {
  const listeners: NavigationLiveListener[] = [];
  const signals: AbortSignal[] = [];
  const live = {
    connect: vi.fn(
      (_id: string, listener: NavigationLiveListener, signal: AbortSignal) => {
        listeners.push(listener);
        signals.push(signal);
      },
    ),
  };
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn(async () => populated),
    navigationLive: live,
  };
  const hook = renderHook(
    ({ id, active }) => useServerDetail(id, adapter, { active }),
    { initialProps: { id: 'server', active: true } },
  );
  return { listeners, signals, live, adapter, hook };
}

it('withdraws and restores navigation on events while idle time issues no reads', async () => {
  const h = harness();
  await flush();
  act(() => h.listeners[0].ready('9007199254740993'));
  await flush();
  h.adapter.open.mockResolvedValue(empty);
  act(() => h.listeners[0].invalidated('9007199254740994'));
  await flush();
  expect(h.hook.result.current.data?.channels).toEqual([]);
  h.adapter.open.mockResolvedValue(populated);
  act(() => h.listeners[0].invalidated('9007199254740995'));
  await flush();
  expect(h.hook.result.current.data).toEqual(populated);
  const count = h.adapter.open.mock.calls.length;
  act(() => {
    h.listeners[0].invalidated('9007199254740994');
    h.listeners[0].ready('9007199254740994');
    vi.advanceTimersByTime(120_000);
  });
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count);
});

it('serializes changes during a pending read into one follow-up', async () => {
  const h = harness();
  await flush();
  let resolve!: (detail: ServerDetail) => void;
  h.adapter.open.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => h.listeners[0].ready('1'));
  const count = h.adapter.open.mock.calls.length;
  act(() => {
    h.listeners[0].invalidated('2');
    h.listeners[0].invalidated('3');
  });
  expect(h.adapter.open).toHaveBeenCalledTimes(count);
  h.adapter.open.mockResolvedValue(empty);
  await act(async () => resolve(populated));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count + 1);
  expect(h.hook.result.current.data?.channels).toEqual([]);
});

it('reconnects with a fresh baseline without polling while disconnected', async () => {
  const h = harness();
  await flush();
  const count = h.adapter.open.mock.calls.length;
  act(() => h.listeners[0].failed(false));
  expect(h.hook.result.current.stale).toBe(true);
  act(() => vi.advanceTimersByTime(1000));
  await flush();
  expect(h.live.connect).toHaveBeenCalledTimes(2);
  expect(h.adapter.open).toHaveBeenCalledTimes(count);
  act(() => h.listeners[1].ready('5'));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count + 1);
});

it('retains stream failure feedback when an earlier navigation read completes', async () => {
  const h = harness();
  await flush();
  let resolve!: (detail: ServerDetail) => void;
  h.adapter.open.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => h.listeners[0].ready('1'));
  act(() => h.listeners[0].failed(false));
  await act(async () => resolve(populated));
  expect(h.hook.result.current.data).toEqual(populated);
  expect(h.hook.result.current.stale).toBe(true);
  expect(h.hook.result.current.error).not.toBe('');
});

it('retires old socket events on navigation and pauses while inactive', async () => {
  const h = harness();
  await flush();
  h.hook.rerender({ id: 'other', active: true });
  await flush();
  expect(h.signals[0].aborted).toBe(true);
  const count = h.adapter.open.mock.calls.length;
  act(() => h.listeners[0].invalidated('99'));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count);
  h.hook.rerender({ id: 'other', active: false });
  await flush();
  expect(h.signals[1].aborted).toBe(true);
  act(() => vi.advanceTimersByTime(30_000));
  await flush();
  expect(h.live.connect).toHaveBeenCalledTimes(2);
  h.hook.rerender({ id: 'other', active: true });
  await flush();
  expect(h.live.connect).toHaveBeenCalledTimes(3);
});

it('clears metadata on confirmed denial but retains stale content on a transient read failure', async () => {
  const h = harness();
  await flush();
  h.adapter.open.mockRejectedValueOnce(new ServerError('Temporary outage'));
  act(() => h.listeners[0].ready('1'));
  await flush();
  expect(h.hook.result.current.data).toEqual(populated);
  expect(h.hook.result.current.stale).toBe(true);
  h.adapter.open.mockRejectedValueOnce(new ServerError('Denied', false, true));
  act(() => h.listeners[0].invalidated('2'));
  await flush();
  expect(h.hook.result.current.data).toBeUndefined();
  expect(h.signals[0].aborted).toBe(true);
});

it('retires pending observations when the logical login changes', async () => {
  const h = harness();
  await flush();
  let resolve!: (detail: ServerDetail) => void;
  h.adapter.open.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => h.listeners[0].ready('1'));
  act(() => clearActiveSession());
  await act(async () => resolve(populated));
  expect(h.hook.result.current.data).toBeUndefined();
  expect(h.signals[0].aborted).toBe(true);
});

it('re-reads once when the mute deadline passes, without polling a stale deadline', async () => {
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const muted: ServerDetail = {
    ...populated,
    muteExpiresAt: deadline,
    channels: [{ ...populated.channels[0], canSendMessages: false }],
  };
  const h = harness();
  h.adapter.open.mockResolvedValue(muted);
  await flush();
  act(() => h.listeners[0].ready('1'));
  await flush();
  const count = h.adapter.open.mock.calls.length;
  act(() => void vi.advanceTimersByTime(59_000));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count);
  // Servers still reports the same deadline (its clock is behind): one read, no loop.
  act(() => void vi.advanceTimersByTime(2_500));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count + 1);
  act(() => void vi.advanceTimersByTime(120_000));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(count + 1);
  h.adapter.open.mockResolvedValue(populated);
  act(() => h.listeners[0].invalidated('2'));
  await flush();
  expect(h.hook.result.current.data).toEqual(populated);
});
