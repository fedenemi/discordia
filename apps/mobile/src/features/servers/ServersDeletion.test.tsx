import { act, createElement } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
  ServerDeletionError,
  type ServerDeletionRecoveryStore,
} from '@discordia/shared';
import { session } from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { ServersScreen } from './ServersScreen';
import { ServerDeletionWorkspace } from './ServerDeletion';
import { router } from 'expo-router';
const runtime = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  path: '/home',
  close: vi.fn(),
  adapter: {
    list: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    createCategory: vi.fn(),
    createChannel: vi.fn(),
    updateChannel: vi.fn(),
    moveChannel: vi.fn(),
    reorderNavigation: vi.fn(),
    deleteChannel: vi.fn(),
    deletion: { confirm: vi.fn(), status: vi.fn() },
  },
}));
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return {
    router: { replace: vi.fn(), push: vi.fn() },
    useLocalSearchParams: () => runtime.params,
    useGlobalSearchParams: () => runtime.params,
    usePathname: () => runtime.path,
    useFocusEffect: (callback: () => void | (() => void)) =>
      useEffect(callback, [callback]),
  };
});
vi.mock('./ServerRail', () => ({
  ServerRail: (props: object) => createElement('ServerRail', props),
}));
vi.mock('./useServerRail', () => ({ useServerRail: () => ({ expanded: false }) }));
vi.mock('../../core/mobileServersAdapter', () => ({
  mobileServersAdapter: runtime.adapter,
}));
vi.mock('../../core/mobileChannelMessagesAdapter', () => ({
  mobileChannelMessagesAdapter: {},
}));
vi.mock('../../core/mobileOwnershipTransfersAdapter', () => ({
  mobileOwnershipTransfersAdapter: {},
}));
vi.mock('../../core/mobileUnreadAdapter', () => ({
  mobileUnreadAdapter: {
    readServer: async (serverId: string) => ({
      serverId,
      hasUnread: false,
      unreadChannelIds: [],
    }),
  },
}));
vi.mock('../../core/mobileVoicePresenceAdapter', () => ({
  mobileVoicePresenceAdapter: {},
}));
vi.mock('../../core/mobileGatewaySession', () => ({
  mobileGatewaySession: { refresh: vi.fn() },
}));
vi.mock('./ServerViews', async () => {
  const { useEffect } = await import('react');
  return {
    CreateServer: () => null,
    ServerDetails: (props: object) => createElement('ServerDetails', props),
    ChannelRoute: (props: object) => {
      useEffect(() => () => runtime.close(), []);
      return createElement('ChannelRoute', props);
    },
  };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const a = '00000000-0000-4000-8000-000000000025';
const b = '00000000-0000-4000-8000-000000000026';
const operation = {
  serverId: a,
  deletionEventId: '00000000-0000-4000-8000-000000000302',
  accessVersion: '1',
  requestedAt: '2026-10-19T21:00:00Z',
  status: 'pending',
  completedAt: null,
};
let view: Root;
let recovery: ServerDeletionRecoveryStore;
beforeEach(() => {
  runtime.path = '/home';
  setActiveSession(session);
  runtime.adapter.list.mockResolvedValue({
    servers: [
      { id: a, name: 'A' },
      { id: b, name: 'B' },
    ],
    nextCursor: null,
  });
  runtime.adapter.deletion.status.mockResolvedValue(operation);
});
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
  vi.clearAllMocks();
});
async function show(selected: string, channel = 'channel') {
  runtime.params = { server: selected, channel };
  recovery = { read: async () => [a], remember: vi.fn(), forget: vi.fn() };
  view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => view.render(workspace()));
}
function workspace(frame = 0) {
  return (
    <ServerDeletionWorkspace adapter={runtime.adapter} store={recovery}>
      <ServersScreen
        key={frame}
        user={{ email: 'user@example.test', displayName: 'User' }}
        profile={vi.fn()}
      />
    </ServerDeletionWorkspace>
  );
}
async function check() {
  const button = view.container
    .queryAll(node => node.type === 'Pressable')
    .find(node =>
      node
        .queryAll(child => child.type === 'Text')
        .some(child => child.children.join('') === 'Comprobar eliminación'),
    )!;
  await act(async () => button.props.onPress());
}
it('retires a matching native channel route, keeps B and the authenticated session', async () => {
  await show(a);
  await check();
  expect(runtime.close).toHaveBeenCalledTimes(1);
  expect(view.container.queryAll(node => node.type === 'ChannelRoute')).toHaveLength(0);
  expect(router.replace).toHaveBeenCalledWith({
    pathname: '/home',
    params: { server: undefined, channel: undefined, view: undefined },
  });
  const rail = view.container.queryAll(node => node.type === 'ServerRail')[0];
  expect(rail.props.list.data.map((item: { id: string }) => item.id)).toEqual([b]);
  expect(getActiveSession()?.identity).toEqual(session.identity);
  expect(runtime.adapter.deletion.confirm).not.toHaveBeenCalled();
});
it('manual recovery of A preserves an unrelated native route and its mounted resources', async () => {
  await show(b);
  await check();
  expect(router.replace).not.toHaveBeenCalled();
  expect(runtime.close).not.toHaveBeenCalled();
  expect(
    view.container.queryAll(node => node.type === 'ChannelRoute')[0].props.serverId,
  ).toBe(b);
  expect(getActiveSession()?.identity).toEqual(session.identity);
});
it('generic denial withdraws the matching route without a completed-purge claim', async () => {
  await show(a);
  const channel = view.container.queryAll(node => node.type === 'ChannelRoute')[0];
  await act(async () => channel.props.unavailable(a, 'forbidden'));
  expect(router.replace).toHaveBeenCalledWith({
    pathname: '/home',
    params: { server: undefined, channel: undefined, view: undefined },
  });
  expect(runtime.adapter.deletion.status).not.toHaveBeenCalled();
  expect(
    view.container.queryAll(
      node =>
        node.type === 'Text' &&
        node.children.join('') === 'Servidor eliminado. Limpieza completada.',
    ),
  ).toHaveLength(0);
});
it('keeps accepted operation identity across Expo Home replacement and failed recovery', async () => {
  await show(b);
  await check();
  runtime.params = { server: b, channel: 'replacement-channel' };
  await act(async () => view.render(workspace(1)));
  const pending = () =>
    view.container.queryAll(
      node =>
        node.type === 'Text' &&
        node.children.join('') === 'Servidor eliminado; limpieza pendiente.',
    );
  expect(pending()).toHaveLength(1);
  expect(runtime.adapter.deletion.status).toHaveBeenCalledTimes(1);
  runtime.adapter.deletion.status.mockRejectedValue(
    new ServerDeletionError('recovery_unavailable'),
  );
  await check();
  expect(pending()).toHaveLength(1);
  expect(runtime.adapter.deletion.confirm).not.toHaveBeenCalled();
});
it('hides the recovery panel on Profile without losing the mounted accepted owner', async () => {
  await show(b);
  await check();
  runtime.path = '/profile';
  await act(async () => view.render(workspace(1)));
  expect(
    view.container.queryAll(
      node =>
        node.type === 'Text' &&
        node.children.join('') === 'Servidor eliminado; limpieza pendiente.',
    ),
  ).toHaveLength(0);
  runtime.path = '/home';
  await act(async () => view.render(workspace(2)));
  expect(
    view.container.queryAll(
      node =>
        node.type === 'Text' &&
        node.children.join('') === 'Servidor eliminado; limpieza pendiente.',
    ),
  ).toHaveLength(1);
  expect(runtime.adapter.deletion.status).toHaveBeenCalledTimes(1);
});
