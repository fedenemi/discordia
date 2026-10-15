import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServersScreen } from './ServersScreen';
import { router } from 'expo-router';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('expo-router', () => ({
  router: { push: vi.fn(), replace: vi.fn() },
  useLocalSearchParams: () => route.params,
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
  return { Text: host('Text'), View: host('View') };
});

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children, ...props }: PropsWithChildren) =>
    createElement('SafeAreaView', props, children),
}));

vi.mock('../../core/mobileChannelMessagesAdapter', () => ({
  mobileChannelMessagesAdapter: {},
}));
vi.mock('../../core/mobileOwnershipTransfersAdapter', () => ({
  mobileOwnershipTransfersAdapter: {},
}));
vi.mock('../../core/mobileUnreadAdapter', () => ({ mobileUnreadAdapter: {} }));
vi.mock('../../core/mobileVoicePresenceAdapter', () => ({
  mobileVoicePresenceAdapter: {},
}));
vi.mock('../../core/mobileGatewaySession', () => ({
  mobileGatewaySession: { refresh: vi.fn() },
}));
vi.mock('../../components/ui/MobileBottomNavigation', () => ({
  MobileBottomNavigation: () => createElement('MobileBottomNavigation'),
}));
vi.mock('./ServerViews', () => ({
  ChannelRoute: () => createElement('ChannelRoute'),
  CreateServer: (props: Record<string, unknown>) => createElement('CreateServer', props),
  ServerDetails: () => createElement('ServerDetails'),
  ServerList: () => createElement('ServerList'),
}));
vi.mock('./styles', () => ({
  styles: {
    safe: {},
    header: {},
    identity: {},
    brand: {},
    hint: {},
    body: {},
  },
}));

afterEach(() => {
  route.params = {};
  vi.clearAllMocks();
});

async function render(params: Record<string, string>) {
  route.params = params;
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    view.render(
      <ServersScreen
        user={{ email: 'user@example.test', displayName: 'Nombre real' }}
        profile={vi.fn()}
      />,
    );
  });
  return view;
}

describe('Mobile Servers screen', () => {
  it('replaces creation with the acknowledged server route without requiring channels', async () => {
    const view = await render({ view: 'create' });
    const creation = view.container.queryAll(node => node.type === 'CreateServer')[0];
    await act(async () =>
      creation.props.created({ id: 'created-server', name: 'Community' }),
    );
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: '/home',
      params: { server: 'created-server' },
    });
    await act(async () => view.unmount());
  });
  it('hides the application header while opening a text channel', async () => {
    const view = await render({ server: 'server-1', channel: 'channel-1' });

    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.children.join('') === 'Discordia',
      ),
    ).toHaveLength(0);
    expect(
      view.container.queryAll(node => node.type === 'MobileBottomNavigation'),
    ).toHaveLength(1);
    expect(view.container.queryAll(node => node.type === 'ChannelRoute')).toHaveLength(1);
    await act(async () => view.unmount());
  });

  it('keeps application navigation on server screens', async () => {
    const view = await render({});

    expect(
      view.container.queryAll(
        node => node.type === 'Text' && node.children.join('') === 'Discordia',
      ),
    ).toHaveLength(1);
    expect(
      view.container.queryAll(node => node.type === 'MobileBottomNavigation'),
    ).toHaveLength(1);
    await act(async () => view.unmount());
  });
});
