import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PushNotificationsAdapter } from '@discordia/shared';
import {
  PUSH_OPEN_MESSAGE,
  PUSH_SERVICE_WORKER_URL,
  readWebPushInstallationId,
  registerWebPushDevice,
  startWebPushOpenBridge,
  subscribeWebPushTarget,
  takeWebPushTarget,
  webPushSupported,
} from './webPush';

const firebase = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({ name: 'app' })),
  getApps: vi.fn((): unknown[] => []),
  getMessaging: vi.fn(() => ({ messaging: true })),
  getToken: vi.fn(async () => 'fcm-web-token'),
}));
vi.mock('@firebase/app', () => ({
  initializeApp: firebase.initializeApp,
  getApps: firebase.getApps,
}));
vi.mock('@firebase/messaging', () => ({
  getMessaging: firebase.getMessaging,
  getToken: firebase.getToken,
}));

const config = {
  firebase: {
    apiKey: 'public-api-key',
    projectId: 'discordia-test',
    messagingSenderId: '1234567890',
    appId: '1:1234567890:web:abc',
  },
  vapidKey: 'public-vapid-key',
};
const registration = { scope: '/' };
const serviceWorker = {
  register: vi.fn(async () => registration),
  ready: Promise.resolve(registration),
};
const adapter = () =>
  ({
    registerDevice: vi.fn(async () => undefined),
  }) as unknown as PushNotificationsAdapter & {
    registerDevice: ReturnType<typeof vi.fn>;
  };

beforeEach(() => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: serviceWorker,
  });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted' });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
});

it('detects the browser push surfaces', () => {
  expect(webPushSupported()).toBe(true);
  Reflect.deleteProperty(navigator, 'serviceWorker');
  expect(webPushSupported()).toBe(false);
});

it('registers the app worker and binds one stable installation', async () => {
  const push = adapter();
  await registerWebPushDevice(push, config);
  const installation = readWebPushInstallationId();
  expect(installation).toMatch(/^[0-9a-f-]{36}$/);
  expect(serviceWorker.register).toHaveBeenCalledWith(PUSH_SERVICE_WORKER_URL, {
    scope: '/',
    updateViaCache: 'none',
  });
  expect(firebase.initializeApp).toHaveBeenCalledWith(config.firebase);
  expect(firebase.getToken).toHaveBeenCalledWith(
    { messaging: true },
    { vapidKey: 'public-vapid-key', serviceWorkerRegistration: registration },
  );
  expect(push.registerDevice).toHaveBeenCalledWith(
    installation,
    'web',
    'fcm-web-token',
    expect.any(AbortSignal),
  );

  firebase.getApps.mockReturnValueOnce([{ name: 'existing' }]);
  await registerWebPushDevice(push, config);
  expect(firebase.initializeApp).toHaveBeenCalledOnce();
  expect(push.registerDevice.mock.calls[1][0]).toBe(installation);
});

it('does not register when the installation cannot be stored', async () => {
  window.localStorage.setItem('discordia.push.installationId', 'not-a-uuid');
  expect(readWebPushInstallationId()).toBeUndefined();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  const push = adapter();
  await expect(registerWebPushDevice(push, config)).rejects.toThrow();
  expect(push.registerDevice).not.toHaveBeenCalled();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  expect(readWebPushInstallationId()).toBeUndefined();
});

it('holds a validated clicked target until a view takes it', () => {
  const container = new EventTarget() as ServiceWorkerContainer;
  startWebPushOpenBridge(container);
  const listener = vi.fn();
  const unsubscribe = subscribeWebPushTarget(listener);
  const post = (data: unknown) =>
    container.dispatchEvent(new MessageEvent('message', { data }));
  post({ type: 'other', data: {} });
  post({ type: PUSH_OPEN_MESSAGE, data: { type: 'mention' } });
  post('text');
  expect(listener).not.toHaveBeenCalled();
  post({
    type: PUSH_OPEN_MESSAGE,
    data: {
      type: 'direct_message',
      conversation_id: '78000000-0000-4000-8000-000000000004',
      author_id: '78000000-0000-4000-8000-000000000005',
      message_id: '78000000-0000-4000-8000-000000000003',
    },
  });
  expect(listener).toHaveBeenCalledOnce();
  expect(takeWebPushTarget()).toMatchObject({
    kind: 'direct_message',
    authorId: '78000000-0000-4000-8000-000000000005',
  });
  expect(takeWebPushTarget()).toBeUndefined();
  unsubscribe();
});
