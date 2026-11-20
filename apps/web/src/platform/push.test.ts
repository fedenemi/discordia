import {
  clearActiveSession,
  setActiveSession,
  type PushNotificationsAdapter,
} from '@discordia/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWebPush, readPushConfig, type PushConfig } from './push';

const config: PushConfig = {
  apiKey: 'k',
  projectId: 'p',
  messagingSenderId: 's',
  appId: 'a',
  vapidKey: 'v',
};

function adapter(): PushNotificationsAdapter {
  return {
    readSettings: vi.fn(async () => ({ pushEnabled: true })),
    writeSettings: vi.fn(async (pushEnabled: boolean) => ({ pushEnabled })),
    registerDevice: vi.fn(async () => undefined),
    deleteDevice: vi.fn(async () => undefined),
  };
}

type Listener = (event: { data: unknown }) => void;

function stubBrowser(permission: NotificationPermission) {
  const listeners = new Set<Listener>();
  const worker = {
    register: vi.fn(async () => ({ scope: '/' })),
    addEventListener: (_type: string, listener: Listener) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) =>
      listeners.delete(listener),
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: worker,
  });
  vi.stubGlobal('PushManager', class {});
  const notification = {
    permission,
    requestPermission: vi.fn(async () => {
      notification.permission = 'granted';
      return 'granted' as const;
    }),
  };
  vi.stubGlobal('Notification', notification);
  return {
    worker,
    notification,
    post: (data: unknown) =>
      listeners.forEach((listener) => listener({ data })),
  };
}

beforeEach(() =>
  setActiveSession({
    accessToken: 'a.b.c',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: 'u1', sessionId: 'x1', isStaff: false },
  }),
);
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('web push', () => {
  it('needs every Firebase value to be configured', () => {
    expect(readPushConfig({} as ImportMetaEnv)).toBeUndefined();
    expect(
      readPushConfig({
        VITE_FIREBASE_API_KEY: 'k',
        VITE_FIREBASE_PROJECT_ID: 'p',
        VITE_FIREBASE_MESSAGING_SENDER_ID: 's',
        VITE_FIREBASE_APP_ID: 'a',
        VITE_FIREBASE_VAPID_KEY: ' v ',
      } as ImportMetaEnv),
    ).toEqual(config);
  });

  it('is unavailable without configuration and does nothing', async () => {
    stubBrowser('default');
    const gateway = adapter();
    const push = createWebPush(gateway, undefined);
    expect(push.available).toBe(false);
    expect(await push.enable()).toBe(false);
    await push.resume();
    await push.forget();
    expect(gateway.registerDevice).not.toHaveBeenCalled();
    expect(gateway.deleteDevice).not.toHaveBeenCalled();
  });

  it('asks for permission, registers the device and reuses its id', async () => {
    const browser = stubBrowser('default');
    const gateway = adapter();
    const token = vi.fn(async () => 'fcm-token');
    const push = createWebPush(gateway, config, token);

    expect(await push.enable()).toBe(true);
    expect(browser.notification.requestPermission).toHaveBeenCalled();
    expect(browser.worker.register).toHaveBeenCalledWith('/push-sw.js');
    const [id, platform, value] = vi.mocked(gateway.registerDevice).mock
      .calls[0];
    expect(platform).toBe('web');
    expect(value).toBe('fcm-token');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    await push.resume();
    expect(vi.mocked(gateway.registerDevice).mock.calls[1][0]).toBe(id);
    await push.forget();
    expect(gateway.deleteDevice).toHaveBeenCalledWith(id, expect.anything());
  });

  it('does not register silently without permission, nor fail sign-in', async () => {
    stubBrowser('default');
    const gateway = adapter();
    const push = createWebPush(gateway, config, async () => 'fcm-token');
    await push.resume();
    expect(gateway.registerDevice).not.toHaveBeenCalled();

    stubBrowser('granted');
    const failing = createWebPush(adapter(), config, async () => {
      throw new Error('messaging unavailable');
    });
    await expect(failing.resume()).resolves.toBeUndefined();
  });

  it('reports only well-formed clicked notifications', () => {
    const browser = stubBrowser('granted');
    const push = createWebPush(adapter(), config, async () => 't');
    const opened = vi.fn();
    const stop = push.onOpen(opened);
    const data = {
      type: 'mention',
      server_id: '10000000-0000-4000-8000-000000000001',
      channel_id: '20000000-0000-4000-8000-000000000001',
      message_id: '30000000-0000-4000-8000-000000000001',
    };
    browser.post({ type: 'other', data });
    browser.post({ type: 'discordia.push.open', data: { type: 'mention' } });
    expect(opened).not.toHaveBeenCalled();
    browser.post({ type: 'discordia.push.open', data });
    expect(opened).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'mention' }),
    );
    stop();
    browser.post({ type: 'discordia.push.open', data });
    expect(opened).toHaveBeenCalledTimes(1);
  });
});
