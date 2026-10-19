import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { Text, View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  createGatewayUnreadAdapter,
  setActiveSession,
  NotificationSessionProvider,
  UnreadError,
  type ServerDetail,
  type RolesAdapter,
  type UnreadAdapter,
  type UnreadLiveAdapter,
} from '@discordia/shared';
import {
  liveHarness,
  session,
  subscriptionId,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';

import { ServerDetails, ServerList } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const focus = vi.hoisted(() => ({ callbacks: new Set<() => void>() }));
const adapters = vi.hoisted(() => ({
  servers: {
    list: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    createCategory: vi.fn(),
    createChannel: vi.fn(),
    moveChannel: vi.fn(),
    reorderNavigation: vi.fn(),
    deleteChannel: vi.fn(),
  },
}));
const rolesAdapter = vi.hoisted(() => ({
  list: vi.fn<RolesAdapter['list']>(),
  create: vi.fn<RolesAdapter['create']>(),
  selectDefault: vi.fn<RolesAdapter['selectDefault']>(),
  replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
  listMembers: vi.fn(),
}));
const roleMemberNamesReader = vi.hoisted(() => vi.fn(async () => new Map()));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: rolesAdapter,
  mobileRoleMemberNamesReader: roleMemberNamesReader,
}));

vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => focus.callbacks.add(callback),
}));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  function FlatList({
    data = [],
    ListHeaderComponent,
    ListEmptyComponent,
    ListFooterComponent,
    renderItem,
  }: {
    data?: readonly unknown[];
    ListHeaderComponent?: ReactNode;
    ListEmptyComponent?: ReactNode;
    ListFooterComponent?: ReactNode;
    renderItem: (input: { item: unknown; index: number }) => ReactNode;
  }) {
    return createElement(
      'FlatList',
      {},
      ListHeaderComponent,
      data.length
        ? data.map((item, index) => renderItem({ item, index }))
        : ListEmptyComponent,
      ListFooterComponent,
    );
  }
  return {
    ...nativePresentation,
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    ActivityIndicator: host('ActivityIndicator'),
    FlatList,
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Share: { share: vi.fn() },
    StyleSheet: { create: (styles: unknown) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('../../core/mobileServersAdapter', () => ({
  mobileServersAdapter: adapters.servers,
}));
vi.mock('./CreateChannelForm', () => ({ CreateChannelForm: () => null }));
vi.mock('./DeleteChannelConfirmation', () => ({ DeleteChannelConfirmation: () => null }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({ VoiceChannel: () => null }));

const firstServer = {
  id: '10000000-0000-4000-8000-000000000001',
  name: 'La Taberna',
  ownerMembershipId: '12000000-0000-4000-8000-000000000001',
};
const secondServer = {
  id: '10000000-0000-4000-8000-000000000002',
  name: 'El Refugio',
  ownerMembershipId: '12000000-0000-4000-8000-000000000002',
};
const detail: ServerDetail = {
  ...firstServer,
  orderVersion: '1',
  canDeleteChannels: false,
  categories: [],
  channels: [
    {
      id: '11000000-0000-4000-8000-000000000001',
      name: 'general',
      kind: 'text',
      position: 0,
      version: 1,
    },
    {
      id: '11000000-0000-4000-8000-000000000003',
      name: 'sala-de-voz',
      kind: 'voice',
      position: 1,
      version: 1,
    },
  ],
};

function snapshot(serverId: string, hasUnread: boolean, channelIds: string[] = []) {
  return { serverId, hasUnread, unreadChannelIds: channelIds };
}

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function button(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === label || text(node, label));
  if (!target) throw new Error(`Button not found: ${label}`);
  return target;
}

async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
}

async function renderList(unreadAdapter: UnreadAdapter, liveAdapter?: UnreadLiveAdapter) {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  const content = (
    <ServerList create={vi.fn()} open={vi.fn()} unreadAdapter={unreadAdapter} />
  );
  await settle(() =>
    view.render(
      liveAdapter ? (
        <NotificationSessionProvider adapter={unreadAdapter} liveAdapter={liveAdapter}>
          {content}
        </NotificationSessionProvider>
      ) : (
        content
      ),
    ),
  );
  return view;
}

async function renderDetails(unreadAdapter: UnreadAdapter, openChannel = vi.fn()) {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await settle(() =>
    view.render(
      <ServerDetails
        id={detail.id}
        back={vi.fn()}
        openChannel={openChannel}
        unreadAdapter={unreadAdapter}
      />,
    ),
  );
  return { view, openChannel };
}

beforeEach(() => {
  adapters.servers.list.mockResolvedValue({
    servers: [firstServer],
    nextCursor: null,
  });
  adapters.servers.open.mockResolvedValue(detail);
});

afterEach(() => {
  focus.callbacks.clear();
  clearActiveSession();
  vi.clearAllMocks();
});

describe('Mobile unread indicators', () => {
  it('updates a nonselected server automatically while the list remains mounted (T5 / AC2,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    adapters.servers.list.mockResolvedValue({
      servers: [firstServer, secondServer],
      nextCursor: null,
    });
    let unread = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async id =>
      snapshot(
        id,
        id === secondServer.id && unread,
        id === secondServer.id && unread ? ['11000000-0000-4000-8000-000000000002'] : [],
      ),
    );
    const view = await renderList({ readServer }, live.adapter);
    expect(readServer).not.toHaveBeenCalled();
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
    unread = true;
    await settle(() => live.invalidate('1', secondServer.id));
    expect(button(view.container, 'Abrir El Refugio, actividad sin leer')).toBeDefined();
    expect(button(view.container, 'Abrir La Taberna')).toBeDefined();
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(adapters.servers.list).toHaveBeenCalledTimes(1);
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  });

  it('retains the feed through route changes and keeps text-only indicators current (T5 / AC2,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    let unread = false;
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id =>
        snapshot(
          id,
          unread,
          unread
            ? [
                '11000000-0000-4000-8000-000000000001',
                '11000000-0000-4000-8000-000000000003',
              ]
            : [],
        ),
      ),
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    const showRoute = (children: ReactNode) =>
      view.render(
        <NotificationSessionProvider adapter={unreadAdapter} liveAdapter={live.adapter}>
          {children}
        </NotificationSessionProvider>,
      );
    await settle(() =>
      showRoute(
        <ServerDetails
          id={detail.id}
          back={vi.fn()}
          openChannel={vi.fn()}
          unreadAdapter={unreadAdapter}
        />,
      ),
    );
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
    // A conversation or profile route replaces the screen, while the provider stays mounted.
    await settle(() =>
      showRoute(
        <View>
          <Text>Conversation</Text>
        </View>,
      ),
    );
    unread = true;
    await settle(() => live.invalidate('1', firstServer.id));
    await settle(() =>
      showRoute(
        <ServerDetails
          id={detail.id}
          back={vi.fn()}
          openChannel={vi.fn()}
          unreadAdapter={unreadAdapter}
        />,
      ),
    );
    expect(
      button(view.container, 'Abrir canal general, actividad sin leer'),
    ).toBeDefined();
    expect(text(view.container, 'Sin leer')).toBeDefined();
    const voiceRow = button(view.container, 'Abrir canal sala-de-voz');
    expect(voiceRow.props.disabled).not.toBe(true);
    expect(voiceRow.props.accessibilityLabel).toBe('Abrir canal sala-de-voz');
    expect(text(voiceRow, 'Sin leer')).toBeUndefined();
    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.children.join('') === 'Sin leer',
      ),
    ).toHaveLength(2);
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    expect(live.attempts[0].connection.close).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('keeps scopes from every loaded page subscribed (T5 / AC1,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    adapters.servers.list
      .mockResolvedValueOnce({ servers: [firstServer], nextCursor: 'page-2' })
      .mockResolvedValueOnce({ servers: [secondServer], nextCursor: null });
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id => snapshot(id, false)),
    };
    const view = await renderList(unreadAdapter, live.adapter);
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
    await settle(() => button(view.container, 'Cargar más servidores').props.onPress());
    expect(live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
      expect.arrayContaining([firstServer.id, secondServer.id]),
      expect.any(String),
    );
    await settle(() => live.ready());
    expect(button(view.container, 'Abrir La Taberna')).toBeDefined();
    expect(button(view.container, 'Abrir El Refugio')).toBeDefined();
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  });

  it('exposes stale recovery feedback and hides provider-uncertain/denied badges without blocking navigation (T5 / AC5,6)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(
        snapshot(firstServer.id, true, ['11000000-0000-4000-8000-000000000001']),
      )
      .mockRejectedValue(new UnreadError('service_unavailable'));
    const view = await renderList({ readServer }, live.adapter);
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
    await settle(() => live.recover('1'));
    expect(text(view.container, 'Actividad sin leer')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Text' && /desactualiz|recuper/i.test(node.children.join('')),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      view.container.queryAll(
        node =>
          node.props.accessibilityRole === 'alert' ||
          node.props.accessibilityLiveRegion === 'polite',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      button(view.container, 'Abrir La Taberna, actividad sin leer').props.disabled,
    ).not.toBe(true);
    await settle(() => live.recover('2', 'provider_unavailable'));
    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    expect(button(view.container, 'Abrir La Taberna').props.disabled).not.toBe(true);
    await settle(() =>
      live.emit({
        type: 'notification.scope_revoked.v1',
        subscription_id: subscriptionId,
        server_id: firstServer.id,
        delivery_seq: '3',
      }),
    );
    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    await act(async () => view.unmount());
  });

  it('keeps partial mark-all feedback after a live later arrival (T5 / AC3,6)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(
        snapshot(firstServer.id, true, ['11000000-0000-4000-8000-000000000001']),
      )
      .mockResolvedValueOnce(snapshot(firstServer.id, false))
      .mockResolvedValue(
        snapshot(firstServer.id, true, ['11000000-0000-4000-8000-000000000001']),
      );
    const markAll = vi.fn(async () => {
      throw new UnreadError('service_unavailable');
    });
    const view = await renderList({ readServer, markAll }, live.adapter);
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
    await settle(() => button(view.container, 'Marcar todo como leído').props.onPress());
    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeDefined();
    await settle(() => live.invalidate('1', firstServer.id));
    expect(text(view.container, 'Actividad sin leer')).toBeDefined();
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeDefined();
    await act(async () => view.unmount());
  });
  it('offers mark-all and refreshes indicators after a failed partial request', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(
        snapshot(firstServer.id, true, ['11000000-0000-4000-8000-000000000001']),
      )
      .mockResolvedValue(snapshot(firstServer.id, false));
    const markAll = vi
      .fn<NonNullable<UnreadAdapter['markAll']>>()
      .mockRejectedValueOnce(new UnreadError('service_unavailable'));
    const view = await renderList({ readServer, markAll });
    expect(text(view.container, 'Actividad sin leer')).toBeDefined();

    await settle(() => button(view.container, 'Marcar todo como leído').props.onPress());
    expect(markAll).toHaveBeenCalledTimes(1);
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('shows aggregate server and text-channel activity with accessible labels, but no voice badge', async () => {
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id =>
        snapshot(id, true, [
          '11000000-0000-4000-8000-000000000001',
          '11000000-0000-4000-8000-000000000003',
        ]),
      ),
    };
    const list = await renderList(unreadAdapter);
    expect(
      list.container.queryAll(
        node =>
          node.type === 'View' &&
          node.props.accessible === true &&
          node.props.accessibilityLabel === 'Actividad sin leer en La Taberna',
      ),
    ).toHaveLength(1);
    expect(button(list.container, 'Abrir La Taberna, actividad sin leer')).toBeDefined();

    const { view } = await renderDetails(unreadAdapter);
    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.children.join('') === 'Sin leer',
      ),
    ).toHaveLength(2);
    expect(
      button(view.container, 'Abrir canal general, actividad sin leer'),
    ).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Abrir canal sala-de-voz, actividad sin leer',
      ),
    ).toHaveLength(0);
    expect(text(view.container, 'sala-de-voz')).toBeDefined();

    await act(async () => list.unmount());
    await act(async () => view.unmount());
  });

  it('loads unread state for each server as another page is added', async () => {
    adapters.servers.list
      .mockResolvedValueOnce({ servers: [firstServer], nextCursor: 'page-2' })
      .mockResolvedValueOnce({ servers: [secondServer], nextCursor: null });
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id => snapshot(id, id === secondServer.id)),
    };
    const view = await renderList(unreadAdapter);

    await settle(() => button(view.container, 'Cargar más servidores').props.onPress());

    expect(adapters.servers.list).toHaveBeenCalledTimes(2);
    expect(unreadAdapter.readServer).toHaveBeenCalledWith(
      secondServer.id,
      expect.any(AbortSignal),
    );
    expect(button(view.container, 'Abrir El Refugio, actividad sin leer')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'View' &&
          node.props.accessibilityLabel === 'Actividad sin leer en El Refugio',
      ),
    ).toHaveLength(1);

    await act(async () => view.unmount());
  });

  it('preserves successful server badges during partial failure without manual reads', async () => {
    adapters.servers.list.mockResolvedValue({
      servers: [firstServer, secondServer],
      nextCursor: null,
    });
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockImplementationOnce(async id => snapshot(id, true))
      .mockImplementationOnce(async () => {
        throw new UnreadError('service_unavailable');
      })
      .mockImplementationOnce(async id => snapshot(id, true))
      .mockImplementationOnce(async id => snapshot(id, false));
    const view = await renderList({ readServer });

    expect(text(view.container, 'Actividad sin leer')).toBeDefined();
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeDefined();
    expect(button(view.container, 'Abrir La Taberna, actividad sin leer')).toBeDefined();
    expect(button(view.container, 'Abrir El Refugio')).toBeDefined();

    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          /Reintentar indicadores|Actualizar actividad/.test(
            String(node.props.accessibilityLabel),
          ),
      ),
    ).toHaveLength(0);
    expect(readServer).toHaveBeenCalledTimes(2);

    await act(async () => view.unmount());
  });

  it('keeps text-channel navigation usable when its unread request fails', async () => {
    const readServer: UnreadAdapter['readServer'] = vi.fn(async () => {
      throw new UnreadError('network_error');
    });
    const { view, openChannel } = await renderDetails({ readServer });

    expect(
      text(view.container, 'No pudimos consultar la actividad sin leer.'),
    ).toBeUndefined();
    const channelButton = button(view.container, 'Abrir canal general');
    expect(channelButton.props.disabled).not.toBe(true);
    await settle(() => channelButton.props.onPress());
    expect(openChannel).toHaveBeenCalledExactlyOnceWith(
      '11000000-0000-4000-8000-000000000001',
    );

    await act(async () => view.unmount());
  });

  it('shows a neutral unread error for a 404 while keeping server navigation available', async () => {
    setActiveSession({
      accessToken: 'test-access',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2099-01-01T00:15:00Z',
      sessionExpiresAt: '2099-01-08T00:00:00Z',
      identity: {
        userId: '33333333-3333-4333-8333-333333333333',
        sessionId: 'login-1',
        isStaff: false,
      },
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 404 }));
    const unreadAdapter = createGatewayUnreadAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });

    const view = await renderList(unreadAdapter);

    expect(
      text(view.container, 'No pudimos consultar la actividad sin leer.'),
    ).toBeDefined();
    expect(text(view.container, 'Este servidor ya no está disponible.')).toBeUndefined();
    expect(button(view.container, 'Abrir La Taberna')).toBeDefined();
    expect(fetcher).toHaveBeenCalledOnce();

    await act(async () => view.unmount());
  });

  it('does not expose manual notification refresh or repeat settled reads', async () => {
    let request = 0;
    const readServer: UnreadAdapter['readServer'] = vi.fn(async id => {
      request += 1;
      return snapshot(id, request > 1);
    });
    const view = await renderList({ readServer });

    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          /Actualizar actividad|Actualizar indicadores/.test(
            String(node.props.accessibilityLabel),
          ),
      ),
    ).toHaveLength(0);
    await settle();
    expect(readServer).toHaveBeenCalledTimes(1);
    expect(adapters.servers.list).toHaveBeenCalledTimes(1);

    await act(async () => view.unmount());
  });

  it('refreshes Servers on focus without redundant unread GETs (T5 / AC4)', async () => {
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id => snapshot(id, false)),
    };
    const view = await renderList(unreadAdapter);
    expect(adapters.servers.list).toHaveBeenCalledTimes(1);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await settle(() => focus.callbacks.forEach(callback => callback()));
    expect(adapters.servers.list).toHaveBeenCalledTimes(1);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await settle(() => focus.callbacks.forEach(callback => callback()));
    expect(adapters.servers.list).toHaveBeenCalledTimes(2);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await act(async () => view.unmount());
  });

  it('refreshes server details after they regain focus without duplicating the entry read', async () => {
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id => snapshot(id, false)),
    };
    const { view } = await renderDetails(unreadAdapter);
    expect(adapters.servers.open).toHaveBeenCalledTimes(1);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await settle(() => focus.callbacks.forEach(callback => callback()));
    expect(adapters.servers.open).toHaveBeenCalledTimes(1);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await settle(() => focus.callbacks.forEach(callback => callback()));
    expect(adapters.servers.open).toHaveBeenCalledTimes(2);
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(1);

    await act(async () => view.unmount());
  });
});
