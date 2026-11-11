import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  mobilePushAdapter,
  mobilePushConfigured,
  readMobilePushInstallationId,
  registerMobilePushToken,
  unregisterMobilePushDevice,
} from './mobilePushDevice';

const native = vi.hoisted(() => ({
  stored: new Map<string, string>(),
  adapter: { registerDevice: vi.fn(async () => undefined) },
  remove: vi.fn(async () => undefined),
  created: vi.fn(),
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => '78000000-0000-4000-8000-0000000000AB',
}));
vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
}));
vi.mock('@discordia/shared', async original => ({
  ...(await original<typeof import('@discordia/shared')>()),
  createGatewayPushNotificationsAdapter: (config: unknown) => {
    native.created(config);
    return native.adapter;
  },
  deletePushDeviceBeforeLogout: native.remove,
}));

const installation = '78000000-0000-4000-8000-0000000000ab';
const extra = Constants.expoConfig!.extra as Record<string, unknown>;

beforeEach(() => {
  vi.mocked(SecureStore.getItemAsync).mockImplementation(
    async key => native.stored.get(key) ?? null,
  );
  vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
    native.stored.set(key, value);
  });
});
afterEach(() => {
  native.stored.clear();
  delete extra.pushNotifications;
  vi.clearAllMocks();
});

it('enables push only for Android builds with Firebase configuration', () => {
  expect(mobilePushConfigured()).toBe(false);
  extra.pushNotifications = true;
  expect(mobilePushConfigured()).toBe(true);
  const os = Platform.OS;
  Object.assign(Platform, { OS: 'ios' });
  expect(mobilePushConfigured()).toBe(false);
  Object.assign(Platform, { OS: os });
});

it('creates one lowercase installation and binds the native token', async () => {
  await registerMobilePushToken('fcm-token-1');
  await registerMobilePushToken('fcm-token-2');
  expect(await readMobilePushInstallationId()).toBe(installation);
  expect(SecureStore.setItemAsync).toHaveBeenCalledOnce();
  expect(native.adapter.registerDevice).toHaveBeenNthCalledWith(
    2,
    installation,
    'android',
    'fcm-token-2',
    expect.any(AbortSignal),
  );
  expect(mobilePushAdapter()).toBe(native.adapter);
  expect(native.created).toHaveBeenCalledOnce();
  expect(native.created).toHaveBeenCalledWith({ apiBaseUrl: 'https://gateway.test' });
});

it('skips registration when the installation cannot be stored', async () => {
  vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('locked'));
  await registerMobilePushToken('fcm-token');
  expect(native.adapter.registerDevice).not.toHaveBeenCalled();
  vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));
  expect(await readMobilePushInstallationId()).toBeUndefined();
});

it('unregisters only an existing installation before logout', async () => {
  await unregisterMobilePushDevice();
  expect(native.remove).not.toHaveBeenCalled();
  native.stored.set('discordia.push-installation-id', installation);
  await unregisterMobilePushDevice();
  expect(native.remove).toHaveBeenCalledWith(native.adapter, installation);
});
