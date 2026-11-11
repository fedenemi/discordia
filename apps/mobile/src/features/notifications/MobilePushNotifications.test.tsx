import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
} from '@discordia/shared';

import { MobilePushNotifications } from './MobilePushNotifications';
import { openDirect } from '../directMessages/DirectSession';

const DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT';
const native = vi.hoisted(() => ({
  configured: true,
  permission: { status: 'undetermined', canAskAgain: true },
  requested: { status: 'granted', canAskAgain: true },
  last: null as unknown,
  tokenListener: undefined as undefined | ((token: { data: unknown }) => void),
  responseListener: undefined as undefined | ((response: unknown) => void),
  register: vi.fn(async () => undefined),
  replace: vi.fn(),
  select: vi.fn(),
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  PermissionStatus: { GRANTED: 'granted', UNDETERMINED: 'undetermined' },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationHandler: vi.fn(),
  setNotificationChannelAsync: vi.fn(async () => null),
  getPermissionsAsync: vi.fn(async () => native.permission),
  requestPermissionsAsync: vi.fn(async () => native.requested),
  getDevicePushTokenAsync: vi.fn(async () => ({ type: 'android', data: 'fcm-token' })),
  addPushTokenListener: vi.fn((listener: (token: { data: unknown }) => void) => {
    native.tokenListener = listener;
    return { remove: vi.fn() };
  }),
  addNotificationResponseReceivedListener: vi.fn(
    (listener: (response: unknown) => void) => {
      native.responseListener = listener;
      return { remove: vi.fn() };
    },
  ),
  getLastNotificationResponseAsync: vi.fn(async () => native.last),
  clearLastNotificationResponseAsync: vi.fn(async () => undefined),
}));
vi.mock('expo-router', () => ({ router: { replace: native.replace } }));
vi.mock('../directMessages/DirectSession', () => ({ openDirect: vi.fn() }));
vi.mock('../../core/mobilePushDevice', () => ({
  PUSH_CHANNEL_ID: 'discordia-activity',
  mobilePushConfigured: () => native.configured,
  registerMobilePushToken: native.register,
}));
vi.mock('@discordia/shared', async original => ({
  ...(await original<typeof import('@discordia/shared')>()),
  useOptionalDirectSession: () => ({ select: native.select }),
}));

const Notifications = await import('expo-notifications');
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const ids = {
  server: '78000000-0000-4000-8000-000000000001',
  channel: '78000000-0000-4000-8000-000000000002',
  message: '78000000-0000-4000-8000-000000000003',
  conversation: '78000000-0000-4000-8000-000000000004',
  author: '78000000-0000-4000-8000-000000000005',
};
const response = (
  identifier: string,
  data: Record<string, string>,
  actionIdentifier = DEFAULT_ACTION,
) => ({
  actionIdentifier,
  notification: { request: { identifier, content: { data } } },
});
const mention = {
  type: 'mention',
  server_id: ids.server,
  channel_id: ids.channel,
  message_id: ids.message,
};
let view: Root | undefined;

async function mount(loggedIn = true) {
  if (loggedIn)
    act(() => {
      setActiveSession({
        accessToken: 'mobile-push-token',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2099-01-01T00:15:00Z',
        sessionExpiresAt: '2099-01-08T00:00:00Z',
        identity: { userId: 'user', sessionId: 'session', isStaff: false },
      });
      setAuthenticatedUser({ email: 'user@example.test', displayName: 'User' });
    });
  await act(async () => {
    view = createRoot();
    view.render(<MobilePushNotifications />);
  });
}

beforeEach(() => {
  native.configured = true;
  native.permission = { status: 'undetermined', canAskAgain: true };
  native.requested = { status: 'granted', canAskAgain: true };
  native.last = null;
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  act(() => clearActiveSession());
  vi.clearAllMocks();
});

it('suppresses foreground notices and registers after asking once', async () => {
  await mount();
  const handler = vi.mocked(Notifications.setNotificationHandler).mock.calls[0][0]!;
  await expect(handler.handleNotification({} as never)).resolves.toEqual({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  });
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
    'discordia-activity',
    { name: 'Menciones y mensajes directos', importance: 4 },
  );
  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledOnce();
  expect(native.register).toHaveBeenCalledWith('fcm-token');
  await act(async () => native.tokenListener?.({ data: 'rotated-token' }));
  expect(native.register).toHaveBeenLastCalledWith('rotated-token');
});

it('does not prompt again after a denial or without Firebase configuration', async () => {
  native.permission = { status: 'denied', canAskAgain: true };
  await mount();
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(native.register).not.toHaveBeenCalled();
  await act(async () => view?.unmount());
  vi.clearAllMocks();

  native.configured = false;
  await mount();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  expect(Notifications.addPushTokenListener).not.toHaveBeenCalled();
});

it('waits for a login before registering or opening targets', async () => {
  native.last = response('cold', mention);
  await mount(false);
  expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();
  expect(Notifications.getLastNotificationResponseAsync).not.toHaveBeenCalled();
});

it('opens a cold-start mention once and clears the stored response', async () => {
  native.last = response('cold', mention);
  await mount();
  expect(native.replace).toHaveBeenCalledExactlyOnceWith({
    pathname: '/home',
    params: { server: ids.server, channel: ids.channel, view: undefined },
  });
  expect(Notifications.clearLastNotificationResponseAsync).toHaveBeenCalledOnce();
  await act(async () => native.responseListener?.(native.last));
  expect(native.replace).toHaveBeenCalledOnce();
});

it('opens a tapped direct message through the session owner', async () => {
  await mount();
  await act(async () =>
    native.responseListener?.(
      response('dm', {
        type: 'direct_message',
        conversation_id: ids.conversation,
        author_id: ids.author,
        message_id: ids.message,
      }),
    ),
  );
  expect(native.select).toHaveBeenCalledWith({ userId: ids.author, name: 'Usuario' });
  expect(openDirect).toHaveBeenCalledOnce();
  await act(async () =>
    native.responseListener?.(response('other-action', mention, 'dismiss')),
  );
  await act(async () =>
    native.responseListener?.(response('malformed', { type: 'mention' })),
  );
  expect(native.replace).not.toHaveBeenCalled();
});
