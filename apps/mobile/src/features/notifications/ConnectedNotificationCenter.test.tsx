import { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import {
  ConnectedNotificationCenter,
  NotificationCenterEntry,
} from './ConnectedNotificationCenter';
import { openDirect } from '../directMessages/DirectSession';

const fixture = vi.hoisted(() => ({
  mention: {
    kind: 'mention' as const,
    id: 'm',
    serverId: 'server',
    channelId: 'channel',
    sequence: '1',
    createdAt: '2026-11-09T12:00:00Z',
  },
  direct: {
    kind: 'direct' as const,
    id: 'd',
    conversationId: 'conversation',
    authorId: 'author',
    sequence: '2',
    createdAt: '2026-11-08T12:00:00Z',
  },
  select: vi.fn(),
  replace: vi.fn(),
  history: vi.fn(),
  back: null as null | (() => boolean),
  foreground: null as null | ((state: string) => void),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return {
    ...nativePresentation,
    BackHandler: {
      addEventListener: (_name: string, callback: () => boolean) => {
        fixture.back = callback;
        return { remove: vi.fn() };
      },
    },
    AppState: {
      currentState: 'active',
      addEventListener: (_name: string, callback: (state: string) => void) => {
        fixture.foreground = callback;
        return { remove: vi.fn() };
      },
    },
  };
});
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return {
    router: { replace: fixture.replace },
    useFocusEffect: (callback: () => (() => void) | undefined) =>
      useEffect(() => callback(), [callback]),
  };
});
vi.mock('../directMessages/DirectSession', () => ({ openDirect: vi.fn() }));
vi.mock('./MobilePushSettings', () => ({ MobilePushSettings: () => null }));
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
}));
vi.mock('@discordia/shared', async original => ({
  ...(await original<typeof import('@discordia/shared')>()),
  createGatewayNotificationHistoryAdapter: vi.fn(() => ({})),
  useNotificationHistory: (adapter: unknown, active: boolean) => {
    fixture.history(adapter, active);
    return {
      items: [fixture.mention, fixture.direct],
      loading: false,
      error: null,
      hasMore: false,
      refresh: vi.fn(),
      loadMore: vi.fn(),
    };
  },
  useOptionalDirectSession: () => ({ select: fixture.select }),
}));

it('opens the independent destination, correct conversations, native Back and foreground binding', async () => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  const close = vi.fn();
  const button = (name: string) =>
    root.container.queryAll(node => node.props.accessibilityLabel === name)[0];
  await act(async () =>
    root.render(<NotificationCenterEntry expanded={false} close={close} />),
  );
  await act(async () => button('Centro de notificaciones').props.onPress());
  expect(close).toHaveBeenCalledOnce();
  expect(fixture.replace).toHaveBeenCalledWith({
    pathname: '/home',
    params: { view: 'notifications', server: undefined, channel: undefined },
  });
  await act(async () => root.render(<ConnectedNotificationCenter topInset={24} />));
  await act(async () => button('Abrir mención').props.onPress());
  expect(fixture.replace).toHaveBeenLastCalledWith({
    pathname: '/home',
    params: { server: 'server', channel: 'channel', view: undefined },
  });
  await act(async () => button('Abrir mensaje directo').props.onPress());
  expect(fixture.select).toHaveBeenCalledWith({ userId: 'author', name: 'Usuario' });
  expect(openDirect).toHaveBeenCalledOnce();
  await act(async () => fixture.foreground?.('background'));
  expect(fixture.history).toHaveBeenLastCalledWith(expect.anything(), false);
  expect(fixture.back?.()).toBe(true);
  expect(fixture.replace).toHaveBeenLastCalledWith('/home');
  await act(async () => root.unmount());
});
