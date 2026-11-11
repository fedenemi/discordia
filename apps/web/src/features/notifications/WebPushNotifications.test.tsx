import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  type PushNotificationsAdapter,
} from '@discordia/shared';
import { startWebPushOpenBridge, PUSH_OPEN_MESSAGE } from '../../core/webPush';
import { WebPushNotifications } from './WebPushNotifications';

const fixture = vi.hoisted(() => ({
  register: vi.fn(async () => undefined),
  supported: true,
  select: vi.fn(),
}));
vi.mock('../../core/webPush', async (original) => ({
  ...(await original<typeof import('../../core/webPush')>()),
  registerWebPushDevice: fixture.register,
  webPushSupported: () => fixture.supported,
}));
vi.mock('@discordia/shared', async (original) => ({
  ...(await original<typeof import('@discordia/shared')>()),
  useOptionalDirectSession: () => ({ select: fixture.select }),
}));

const session = {
  accessToken: 'web-push-test-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '12000000-0000-4000-8000-000000000001',
    sessionId: '13000000-0000-4000-8000-000000000001',
    isStaff: false,
  },
};
const config = {
  firebase: {
    apiKey: 'k',
    projectId: 'p',
    messagingSenderId: '1',
    appId: 'a',
  },
  vapidKey: 'v',
};
const adapter = {} as PushNotificationsAdapter;
const container = new EventTarget() as ServiceWorkerContainer;
startWebPushOpenBridge(container);
const relay = (data: Record<string, string>) =>
  act(() => {
    container.dispatchEvent(
      new MessageEvent('message', { data: { type: PUSH_OPEN_MESSAGE, data } }),
    );
  });
const ids = {
  server: '78000000-0000-4000-8000-000000000001',
  channel: '78000000-0000-4000-8000-000000000002',
  message: '78000000-0000-4000-8000-000000000003',
  author: '78000000-0000-4000-8000-000000000005',
};

function login() {
  act(() => {
    setActiveSession(session);
    setAuthenticatedUser({ email: 'user@example.test', displayName: 'User' });
  });
}

beforeEach(() => {
  vi.stubGlobal('Notification', { permission: 'granted' });
  fixture.supported = true;
});
afterEach(() => {
  cleanup();
  act(() => clearActiveSession());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

it('silently re-binds a granted browser once per login', () => {
  const view = render(
    <WebPushNotifications adapter={adapter} config={config} />,
  );
  expect(fixture.register).not.toHaveBeenCalled();
  login();
  view.rerender(<WebPushNotifications adapter={adapter} config={config} />);
  expect(fixture.register).toHaveBeenCalledOnce();
  expect(fixture.register).toHaveBeenCalledWith(adapter, config);
});

it('never prompts or registers without permission, support or configuration', () => {
  login();
  vi.stubGlobal('Notification', { permission: 'default' });
  render(<WebPushNotifications adapter={adapter} config={config} />);
  cleanup();
  vi.stubGlobal('Notification', { permission: 'granted' });
  render(<WebPushNotifications adapter={adapter} config={undefined} />);
  cleanup();
  fixture.supported = false;
  render(<WebPushNotifications adapter={adapter} config={config} />);
  expect(fixture.register).not.toHaveBeenCalled();
});

it('opens a clicked mention after login through the workspace route', () => {
  const popstate = vi.fn();
  window.addEventListener('popstate', popstate);
  render(<WebPushNotifications adapter={adapter} config={undefined} />);
  relay({
    type: 'mention',
    server_id: ids.server,
    channel_id: ids.channel,
    message_id: ids.message,
  });
  expect(popstate).not.toHaveBeenCalled();
  login();
  expect(window.location.pathname).toBe('/home');
  expect(window.location.hash).toBe(
    `#server/${ids.server}/channel/${ids.channel}`,
  );
  expect(popstate).toHaveBeenCalledOnce();
  window.removeEventListener('popstate', popstate);
});

it('selects the direct-message author without placing it in the URL', () => {
  login();
  render(<WebPushNotifications adapter={adapter} config={undefined} />);
  relay({
    type: 'direct_message',
    conversation_id: '78000000-0000-4000-8000-000000000004',
    author_id: ids.author,
    message_id: ids.message,
  });
  expect(fixture.select).toHaveBeenCalledWith({
    userId: ids.author,
    name: 'Usuario',
  });
  expect(window.location.hash).toBe('#direct');
  expect(window.location.href).not.toContain(ids.author);
});
