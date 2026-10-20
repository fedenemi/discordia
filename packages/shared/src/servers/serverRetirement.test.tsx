import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
  otherServerId,
  snapshot,
} from '../notifications/unreadLive.test-support';
import {
  start,
  settle,
} from '../notifications/notificationSession.test-support';
import type { ServerUnreadSnapshot } from '../notifications/unread';
import { mockServersAdapter } from './mockServersAdapter';
import { useServerDetail, useServerList } from './hooks';
import {
  ServerMetadataSessionProvider,
  useServerMetadataSession,
} from './serverMetadataSession';
import {
  isServerRetired,
  retireServer,
  serverSessionKey,
} from './serverRetirement';
import type { NavigationLiveListener } from './navigationLive';
import { ServerError, type ServerDetail, type ServerPage } from './servers';

const detail: ServerDetail = {
  id: serverId,
  name: 'Group',
  ownerMembershipId: '00000000-0000-4000-8000-000000000001',
  orderVersion: '1',
  categories: [],
  channels: [],
};
const page: ServerPage = {
  servers: [detail, { ...detail, id: otherServerId }],
  nextCursor: 'next',
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

it('merges live metadata without restoring a terminal list entry or selected detail', async () => {
  const baseline = { ...detail, settingsVersion: '7' };
  const adapter = {
    ...mockServersAdapter,
    list: vi.fn().mockResolvedValue({
      servers: [baseline, { ...baseline, id: otherServerId }],
      nextCursor: 'next',
    }),
    open: vi.fn().mockResolvedValue(baseline),
  };
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(ServerMetadataSessionProvider, { adapter }, children);
  const hook = renderHook(
    () => ({
      list: useServerList(adapter),
      selected: useServerDetail(serverId, adapter),
      metadata: useServerMetadataSession(),
    }),
    { wrapper },
  );
  await settle();
  const coordinator = hook.result.current.metadata.coordinator!;
  await settle(() =>
    coordinator.observe({ ...baseline, name: 'Renamed', settingsVersion: '8' }),
  );
  expect(hook.result.current.list.data[0].name).toBe('Renamed');
  expect(hook.result.current.selected.data?.name).toBe('Renamed');
  expect(hook.result.current.list.nextCursor).toBe('next');
  await settle(() => retireServer(serverId, serverSessionKey()));
  await settle(() => {
    coordinator.observe({
      ...baseline,
      name: 'Late metadata',
      settingsVersion: '9',
    });
    coordinator.observe({
      ...baseline,
      id: otherServerId,
      name: 'Other renamed',
      settingsVersion: '8',
    });
  });
  expect(hook.result.current.list.data.map((item) => item.id)).toEqual([
    otherServerId,
  ]);
  expect(hook.result.current.list.data[0].name).toBe('Other renamed');
  expect(hook.result.current.selected.data).toBeUndefined();
  expect(hook.result.current.selected.accessDenied).toBe(true);
});

it('does not seed a replacement login metadata cache from the previous discovery page', async () => {
  const pending = deferred<ServerPage>();
  const baseline = { ...detail, settingsVersion: '7' };
  const adapter = {
    ...mockServersAdapter,
    list: vi
      .fn()
      .mockResolvedValueOnce({ servers: [baseline], nextCursor: null })
      .mockReturnValue(pending.promise),
  };
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(ServerMetadataSessionProvider, { adapter }, children);
  const hook = renderHook(
    () => ({
      list: useServerList(adapter),
      metadata: useServerMetadataSession(),
    }),
    { wrapper },
  );
  await settle();
  expect(
    hook.result.current.metadata.observations[serverId]?.data,
  ).toBeTruthy();
  await settle(() =>
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        userId: 'replacement-user',
        sessionId: 'replacement-login',
      },
    }),
  );
  expect(hook.result.current.list.data).toEqual([]);
  expect(
    hook.result.current.metadata.observations[serverId]?.data,
  ).toBeUndefined();
});

it('filters late pages, repairs pagination and survives route remounts for the same login', async () => {
  const more = deferred<ServerPage>();
  const refresh = deferred<ServerPage>();
  const list = vi
    .fn()
    .mockResolvedValueOnce(page)
    .mockReturnValueOnce(more.promise)
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValue(page);
  const adapter = { ...mockServersAdapter, list };
  const hook = renderHook(() => useServerList(adapter));
  await settle();
  let paging!: Promise<void>;
  act(() => {
    paging = hook.result.current.loadMore();
  });
  await settle(() => retireServer(serverId, serverSessionKey()));
  expect(hook.result.current.data.map((item) => item.id)).toEqual([
    otherServerId,
  ]);
  await act(async () => {
    more.resolve(page);
    await paging;
    refresh.resolve(page);
  });
  expect(hook.result.current.data.map((item) => item.id)).toEqual([
    otherServerId,
  ]);
  expect(list).toHaveBeenNthCalledWith(3);
  hook.unmount();
  const again = renderHook(() => useServerList(adapter));
  await settle();
  expect(again.result.current.data.map((item) => item.id)).toEqual([
    otherServerId,
  ]);
  await settle(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(isServerRetired(serverId)).toBe(true);
  await settle(() =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'replacement' },
    }),
  );
  expect(isServerRetired(serverId)).toBe(false);
  expect(again.result.current.data).toHaveLength(2);
});

it('fences old session list callbacks while allowing current authoritative discovery', async () => {
  const late = deferred<ServerPage>();
  const list = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue({
      servers: [{ ...detail, id: otherServerId }],
      nextCursor: null,
    });
  const adapter = { ...mockServersAdapter, list };
  const hook = renderHook(() => useServerList(adapter));
  const old = hook.result.current;
  await settle(() =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, userId: 'other' },
    }),
  );
  await settle(() => late.resolve(page));
  await act(async () => {
    old.remove(otherServerId);
    old.retry();
    await old.loadMore();
  });
  expect(hook.result.current.data.map((item) => item.id)).toEqual([
    otherServerId,
  ]);
});

it('retires pending detail/watch callbacks on explicit deletion and blocks reopen', async () => {
  const late = deferred<ServerDetail>();
  const listeners: NavigationLiveListener[] = [];
  const live = {
    connect: vi.fn((_id: string, listener: NavigationLiveListener) => {
      listeners.push(listener);
    }),
  };
  const open = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue(detail);
  const adapter = { ...mockServersAdapter, open, navigationLive: live };
  const hook = renderHook(() => useServerDetail(serverId, adapter));
  await settle(() => listeners[0].failed(true, 'server_deleted'));
  await settle(() => {
    late.resolve(detail);
    listeners[0].ready('99');
  });
  expect(hook.result.current).toMatchObject({
    data: undefined,
    accessDenied: true,
    unavailableReason: 'server_deleted',
  });
  await settle(() => hook.result.current.retry());
  hook.unmount();
  const again = renderHook(() => useServerDetail(serverId, adapter));
  await settle();
  expect(open).toHaveBeenCalledTimes(1);
  expect(again.result.current.data).toBeUndefined();
  expect(live.connect).toHaveBeenCalledTimes(1);
});

it('withdraws generic denial without terminal exclusion and clears it on an authorized retry', async () => {
  const listeners: NavigationLiveListener[] = [];
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn().mockResolvedValue(detail),
    navigationLive: {
      connect: vi.fn((_id: string, listener: NavigationLiveListener) => {
        listeners.push(listener);
      }),
    },
  };
  const hook = renderHook(() => useServerDetail(serverId, adapter));
  await settle();
  await settle(() => listeners[0].failed(true, 'server_suspended'));
  expect(hook.result.current).toMatchObject({
    accessDenied: true,
    unavailableReason: 'server_suspended',
    data: undefined,
  });
  expect(isServerRetired(serverId)).toBe(false);
  await settle(() => hook.result.current.retry());
  expect(hook.result.current).toMatchObject({
    data: detail,
    accessDenied: false,
    unavailableReason: undefined,
  });
  adapter.open.mockRejectedValueOnce(new ServerError('Denied', false, true));
  await settle(() => hook.result.current.retry());
  expect(hook.result.current).toMatchObject({
    data: undefined,
    accessDenied: true,
    unavailableReason: undefined,
  });
  expect(isServerRetired(serverId)).toBe(false);
});

it('retires old navigation callbacks on login replacement even if the token value is unchanged', async () => {
  const listeners: NavigationLiveListener[] = [];
  const signals: AbortSignal[] = [];
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn().mockResolvedValue(detail),
    navigationLive: {
      connect: vi.fn(
        (
          _id: string,
          listener: NavigationLiveListener,
          signal: AbortSignal,
        ) => {
          listeners.push(listener);
          signals.push(signal);
        },
      ),
    },
  };
  renderHook(() => useServerDetail(serverId, adapter));
  await settle();
  await settle(() =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'replacement' },
    }),
  );
  expect(signals[0].aborted).toBe(true);
  expect(listeners).toHaveLength(2);
  await settle(() => listeners[0].failed(true, 'server_deleted'));
  expect(isServerRetired(serverId)).toBe(false);
});

it('removes only matching notification scopes and rejects late reads/registration', async () => {
  vi.useFakeTimers();
  const late = deferred<ServerUnreadSnapshot>();
  const readServer = vi.fn(async (id: string) =>
    id === serverId ? late.promise : snapshot(id),
  );
  const h = await start([serverId, otherServerId], { readServer });
  await h.boot();
  const capturedRegistration = h.result.current.retainScopes;
  await settle(() => retireServer(serverId, serverSessionKey()));
  await settle(() => {
    late.resolve(snapshot(serverId, true));
    capturedRegistration([serverId]);
    h.live.invalidate('1', serverId);
  });
  expect(h.result.current.snapshots[serverId]).toBeUndefined();
  expect(h.result.current.snapshots[otherServerId]).toEqual(
    snapshot(otherServerId),
  );
  expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
  expect(readServer.mock.calls.filter(([id]) => id === serverId)).toHaveLength(
    1,
  );
  const key = serverSessionKey();
  await settle(() =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, userId: 'replacement' },
    }),
  );
  await settle(() => {
    capturedRegistration([serverId]);
    retireServer(serverId, key);
  });
  expect(isServerRetired(serverId)).toBe(false);
  expect(h.result.current.snapshots).toEqual({});
});
