import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnreadError, type UnreadAdapter } from '@discordia/shared';

import { ServerDetails, ServerList } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const adapters = vi.hoisted(() => ({
  servers: {
    list: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    createChannel: vi.fn(),
  },
  unread: { readServer: vi.fn() },
}));

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('expo-router', () => ({
  useFocusEffect: () => undefined,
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
    data?: unknown[];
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
vi.mock('../../core/mobileUnreadAdapter', () => ({
  mobileUnreadAdapter: adapters.unread,
}));
vi.mock('../../core/mobileInvitationsAdapter', () => ({
  mobileInvitationsAdapter: {},
}));

const detail = {
  id: 'server-1',
  name: 'La Taberna',
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' as const },
    { id: 'voice-1', name: 'general-voice', kind: 'voice' as const },
  ],
};

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function press(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(node => text(node, label));
  const onPress: unknown = target?.props.onPress;
  if (typeof onPress !== 'function') throw new Error(`Button not found: ${label}`);
  onPress();
}

async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  adapters.servers.list.mockResolvedValue({
    servers: [{ id: detail.id, name: detail.name }],
    nextCursor: null,
  });
  adapters.servers.open.mockResolvedValue(detail);
});

afterEach(() => vi.clearAllMocks());

describe('Mobile unread indicators', () => {
  it('shows aggregate server and text-channel activity without marking voice', async () => {
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async id => ({
        serverId: id,
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      })),
    };
    const list: Root = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      list.render(
        <ServerList create={vi.fn()} open={vi.fn()} unreadAdapter={unreadAdapter} />,
      ),
    );
    expect(text(list.container, 'Actividad sin leer')).toBeDefined();

    const details: Root = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      details.render(
        <ServerDetails
          id={detail.id}
          back={vi.fn()}
          openChannel={vi.fn()}
          unreadAdapter={unreadAdapter}
        />,
      ),
    );
    expect(text(details.container, 'Sin leer')).toBeDefined();
    expect(text(details.container, '◖◗ general-voice')).toBeDefined();

    await act(async () => list.unmount());
    await act(async () => details.unmount());
  });

  it('keeps the server list usable and retries a failed indicator request', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockRejectedValueOnce(new UnreadError('service_unavailable'))
      .mockResolvedValue({
        serverId: detail.id,
        hasUnread: false,
        unreadChannelIds: [],
      });
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      view.render(
        <ServerList create={vi.fn()} open={vi.fn()} unreadAdapter={{ readServer }} />,
      ),
    );
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeDefined();
    expect(
      view.container
        .queryAll(node => node.type === 'Pressable')
        .find(node => node.props.accessibilityLabel === 'Abrir La Taberna'),
    ).toBeDefined();

    await settle(() => press(view.container, 'Reintentar indicadores'));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(
      text(view.container, 'La actividad sin leer no está disponible por el momento.'),
    ).toBeUndefined();

    await act(async () => view.unmount());
  });
});
