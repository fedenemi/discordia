import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  createGatewayUnreadAdapter,
  setActiveSession,
  UnreadError,
  type ServerDetail,
  type UnreadAdapter,
} from '@discordia/shared';

import { ServerDetails, ServerList } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const focus = vi.hoisted(() => ({ callbacks: new Set<() => void>() }));
const adapters = vi.hoisted(() => ({
  servers: {
    list: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    createChannel: vi.fn(),
    deleteChannel: vi.fn(),
  },
}));

vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => focus.callbacks.add(callback),
}));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));

vi.mock('react-native', () => {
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

const firstServer = { id: 'server-1', name: 'La Taberna' };
const secondServer = { id: 'server-2', name: 'El Refugio' };
const detail: ServerDetail = {
  ...firstServer,
  canDeleteChannels: false,
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' },
    { id: 'voice-1', name: 'sala-de-voz', kind: 'voice' },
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
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderList(unreadAdapter: UnreadAdapter) {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await settle(() =>
    view.render(
      <ServerList create={vi.fn()} open={vi.fn()} unreadAdapter={unreadAdapter} />,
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
  it('offers mark-all and refreshes indicators after a failed partial request', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(firstServer.id, true, ['text-1']))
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
      readServer: vi.fn(async id => snapshot(id, true, ['text-1', 'voice-1'])),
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
    ).toHaveLength(1);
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
    expect(text(view.container, '◖◗ sala-de-voz')).toBeDefined();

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
    expect(text(view.container, 'Abrir El Refugio')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'View' &&
          node.props.accessibilityLabel === 'Actividad sin leer en El Refugio',
      ),
    ).toHaveLength(1);

    await act(async () => view.unmount());
  });

  it('preserves successful server badges during partial failure and retries without blocking navigation', async () => {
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

    await settle(() => button(view.container, 'Reintentar indicadores').props.onPress());

    expect(readServer).toHaveBeenCalledTimes(4);
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeUndefined();
    expect(text(view.container, 'Actividad sin leer')).toBeDefined();

    await act(async () => view.unmount());
  });

  it('keeps text-channel navigation usable when its unread request fails', async () => {
    const readServer: UnreadAdapter['readServer'] = vi.fn(async () => {
      throw new UnreadError('network_error');
    });
    const { view, openChannel } = await renderDetails({ readServer });

    expect(
      text(view.container, 'No pudimos consultar la actividad sin leer.'),
    ).toBeDefined();
    const channelButton = button(view.container, 'Abrir canal general');
    expect(channelButton.props.disabled).not.toBe(true);
    await settle(() => channelButton.props.onPress());
    expect(openChannel).toHaveBeenCalledExactlyOnceWith('text-1');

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

  it('offers manual refresh independently from the server list request', async () => {
    let request = 0;
    const readServer: UnreadAdapter['readServer'] = vi.fn(async id => {
      request += 1;
      return snapshot(id, request > 1);
    });
    const view = await renderList({ readServer });

    expect(text(view.container, 'Actividad sin leer')).toBeUndefined();
    expect(button(view.container, 'Actualizar actividad sin leer')).toBeDefined();
    await settle(() => button(view.container, 'Actualizar indicadores').props.onPress());

    expect(readServer).toHaveBeenCalledTimes(2);
    expect(adapters.servers.list).toHaveBeenCalledTimes(1);
    expect(text(view.container, 'Actividad sin leer')).toBeDefined();

    await act(async () => view.unmount());
  });

  it('skips duplicate reads on first focus, then refreshes after the list regains focus', async () => {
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
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(2);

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
    expect(unreadAdapter.readServer).toHaveBeenCalledTimes(2);

    await act(async () => view.unmount());
  });
});
