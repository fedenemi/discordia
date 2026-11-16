import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { useRoleCatalog } from '../roles/hooks';
import type { RolesAdapter } from '../roles/roles';
import {
  role,
  selectedDefault,
  serverId,
  session,
} from '../roles/testFixtures';
import {
  LiveGatewayProvider,
  useLiveRefresh,
  useLiveStatus,
} from './LiveGatewayProvider';
import type {
  LiveDispatch,
  LiveGateway,
  LiveResync,
  LiveStatus,
} from './liveGateway';

/** A hand-driven gateway: tests decide exactly which frame a feature sees. */
function fakeGateway() {
  const events = new Map<string, Set<(dispatch: LiveDispatch) => void>>();
  const resyncs = new Set<(resync: LiveResync) => void>();
  const listeners = new Set<() => void>();
  let status: LiveStatus = 'ready';
  const stop = vi.fn();
  const gateway: LiveGateway = {
    start: () => stop,
    status: () => status,
    onStatus(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvent(event, handler) {
      const set = events.get(event) ?? new Set();
      events.set(event, set);
      set.add(handler);
      return () => void set.delete(handler);
    },
    onResync(handler) {
      resyncs.add(handler);
      return () => void resyncs.delete(handler);
    },
  };
  return {
    gateway,
    stop,
    emit: (dispatch: LiveDispatch) =>
      events.get(dispatch.event)?.forEach((handler) => handler(dispatch)),
    resync: (scope: LiveResync) => resyncs.forEach((handler) => handler(scope)),
    setStatus(next: LiveStatus) {
      status = next;
      listeners.forEach((listener) => listener());
    },
    handlers: () =>
      [...events.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

function adapter(): RolesAdapter {
  return {
    list: vi.fn(async () => ({ roles: [role], nextCursor: null })),
    create: vi.fn(async () => role),
    selectDefault: vi.fn(async () => selectedDefault),
    delete: vi.fn(async () => {}),
    replacePermissions: vi.fn(async () => role),
  };
}

const wireRole = {
  id: '21000000-0000-4000-8000-0000000000aa',
  server_id: serverId,
  name: 'Moderación',
  permissions: ['view_channels'],
  hierarchy_position: 900,
  version: 1,
  is_default: false,
};
const created = (
  data: Record<string, unknown>,
  server = serverId,
): LiveDispatch => ({
  event: 'server.role.created',
  serverId: server,
  data,
});

function mount(fake: ReturnType<typeof fakeGateway>, api: RolesAdapter) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={fake.gateway}>{children}</LiveGatewayProvider>
  );
  return renderHook(
    () => ({ catalog: useRoleCatalog(serverId, api), status: useLiveStatus() }),
    { wrapper },
  );
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('adds a role created by someone else without another HTTP read', async () => {
  const fake = fakeGateway();
  const api = adapter();
  const { result, unmount } = mount(fake, api);
  await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
  act(() => fake.emit(created({ role: wireRole })));
  act(() => fake.emit(created({ role: wireRole })));
  act(() =>
    fake.emit(
      created(
        { role: { ...wireRole, server_id: session.identity.userId } },
        session.identity.userId,
      ),
    ),
  );
  expect(result.current.catalog.roles.map((item) => item.id)).toEqual([
    role.id,
    wireRole.id,
  ]);
  expect(result.current.catalog.roles.at(-1)).toMatchObject({
    name: 'Moderación',
    hierarchyPosition: 900,
    isDefault: false,
  });
  expect(api.list).toHaveBeenCalledTimes(1);
  unmount();
  expect(fake.handlers()).toBe(0);
  expect(fake.stop).toHaveBeenCalled();
});

it('re-reads instead of trusting a malformed payload or a partially loaded catalog', async () => {
  const fake = fakeGateway();
  const api = adapter();
  vi.mocked(api.list).mockResolvedValueOnce({
    roles: [role],
    nextCursor: role.id,
  });
  const { result } = mount(fake, api);
  await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
  act(() => fake.emit(created({ role: wireRole })));
  expect(result.current.catalog.roles).toEqual([role]);
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () =>
    fake.emit(created({ role: { ...wireRole, version: 0 } })),
  );
  expect(api.list).toHaveBeenCalledTimes(2);
});

it('re-reads on a resync for this server or for everything, not for another server', async () => {
  const fake = fakeGateway();
  const api = adapter();
  const { result } = mount(fake, api);
  await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
  await act(async () => fake.resync({ serverId: session.identity.userId }));
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => fake.resync({ serverId }));
  await act(async () => fake.resync({}));
  expect(api.list).toHaveBeenCalledTimes(3);
});

it('publishes the connection status and stays idle without a provider', () => {
  const fake = fakeGateway();
  const { result } = mount(fake, adapter());
  expect(result.current.status).toBe('ready');
  act(() => fake.setStatus('reconnecting'));
  expect(result.current.status).toBe('reconnecting');
  expect(renderHook(() => useLiveStatus()).result.current).toBe('idle');
});

const event = (name: string, data: Record<string, unknown>): LiveDispatch => ({
  event: name,
  serverId,
  data,
});

it('applies role edits, reorders, default changes and deletions with the new access revision', async () => {
  const fake = fakeGateway();
  const api = adapter();
  const { result } = mount(fake, api);
  await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
  act(() => fake.emit(created({ role: wireRole })));
  act(() =>
    fake.emit(
      event('server.role.updated', {
        role: { ...wireRole, name: 'Guardia', version: 2 },
        access_version: '9007199254740993',
      }),
    ),
  );
  expect(result.current.catalog.roles.at(-1)).toMatchObject({
    name: 'Guardia',
    version: 2,
  });
  expect(result.current.catalog.accessVersion).toBe('9007199254740993');
  act(() =>
    fake.emit(
      event('server.role.reordered', {
        roles: [{ id: wireRole.id, hierarchy_position: 0, version: 3 }],
        access_version: '9007199254740994',
      }),
    ),
  );
  expect(result.current.catalog.roles[0]).toMatchObject({
    id: wireRole.id,
    version: 3,
  });
  act(() =>
    fake.emit(event('server.default_role.selected', { role_id: wireRole.id })),
  );
  expect(result.current.catalog.roles.map((item) => item.isDefault)).toEqual([
    true,
    false,
  ]);
  act(() =>
    fake.emit(
      event('server.role.deleted', {
        role_id: wireRole.id,
        access_version: '9007199254740995',
      }),
    ),
  );
  expect(result.current.catalog.roles.map((item) => item.id)).toEqual([
    role.id,
  ]);
  expect(result.current.catalog.accessVersion).toBe('9007199254740995');
  expect(api.list).toHaveBeenCalledTimes(1);
});

it.each([
  ['server.role.updated', { role: { ...wireRole, version: 0 } }],
  ['server.role.deleted', { role_id: 'not-a-uuid' }],
  [
    'server.role.reordered',
    { roles: [{ id: wireRole.id, hierarchy_position: -1, version: 1 }] },
  ],
  ['server.role.updated', { role: wireRole, access_version: '01' }],
  ['server.default_role.selected', {}],
])(
  're-reads the catalog instead of applying an untrusted %s payload',
  async (name, data) => {
    const fake = fakeGateway();
    const api = adapter();
    const { result } = mount(fake, api);
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    await act(async () => fake.emit(event(name, data)));
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(result.current.catalog.roles).toEqual([role]);
  },
);

it('re-reads only for its own events and server, on resync, and stops after unmount', () => {
  const fake = fakeGateway();
  const refresh = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={fake.gateway}>{children}</LiveGatewayProvider>
  );
  const { unmount } = renderHook(
    () =>
      useLiveRefresh(
        ['server.member.joined', 'server.member.removed'],
        refresh,
        serverId,
      ),
    { wrapper },
  );
  const other = session.identity.userId;
  act(() => fake.emit({ event: 'server.member.joined', serverId, data: {} }));
  act(() => fake.emit({ event: 'server.member.removed', serverId, data: {} }));
  act(() =>
    fake.emit({ event: 'server.member.joined', serverId: other, data: {} }),
  );
  act(() => fake.emit({ event: 'server.role.created', serverId, data: {} }));
  expect(refresh).toHaveBeenCalledTimes(2);
  act(() => fake.resync({ serverId: other }));
  act(() => fake.resync({ serverId }));
  act(() => fake.resync({}));
  expect(refresh).toHaveBeenCalledTimes(4);
  unmount();
  act(() => fake.emit({ event: 'server.member.joined', serverId, data: {} }));
  expect(refresh).toHaveBeenCalledTimes(4);
});

it('refreshes for user-addressed events that carry no server when unscoped', () => {
  const fake = fakeGateway();
  const refresh = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={fake.gateway}>{children}</LiveGatewayProvider>
  );
  renderHook(() => useLiveRefresh(['server.joined', 'server.left'], refresh), {
    wrapper,
  });
  act(() =>
    fake.emit({ event: 'server.joined', data: { server_id: serverId } }),
  );
  act(() => fake.emit({ event: 'server.left', data: { server_id: serverId } }));
  expect(refresh).toHaveBeenCalledTimes(2);
});
