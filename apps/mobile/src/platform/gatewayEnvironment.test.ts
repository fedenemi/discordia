import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  read: vi.fn<() => string | null>(),
  write: vi.fn<(key: string, value: string) => Promise<void>>(),
  platform: { OS: 'android' },
}));
vi.mock('react-native', () => ({ Platform: store.platform }));
vi.mock('expo-secure-store', () => ({
  getItem: store.read,
  setItemAsync: store.write,
}));

beforeEach(() => {
  vi.resetModules();
  store.platform.OS = 'android';
  store.read.mockReset().mockReturnValue(null);
  store.write.mockReset().mockResolvedValue(undefined);
  vi.stubEnv('EXPO_PUBLIC_API_RENDER_URL', 'https://discordia-gateway.onrender.com');
  vi.stubEnv('EXPO_PUBLIC_API_LOCAL_URL', 'http://localhost:18006');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Android Gateway selection', () => {
  it('starts in Render and ignores a damaged or unreadable preference', async () => {
    store.read.mockImplementation(() => {
      throw new Error('Locked');
    });
    const gateway = await import('./gatewayEnvironment');
    expect(gateway.selectedGateway).toBe('render');
    expect(gateway.startupGatewayOrigin()).toBe('https://discordia-gateway.onrender.com');
  });

  it('uses both compiled origins in the same bundle after switching and reloading', async () => {
    const cloud = await import('./gatewayEnvironment');
    const cloudKeys = ['discordia.session', 'discordia.pin'].map(key =>
      cloud.gatewayStorageKey(key),
    );
    store.write.mockImplementation(async (_key, value) => {
      store.read.mockReturnValue(value);
    });
    const reload = vi.fn().mockResolvedValue(undefined);
    await cloud.selectGateway('local', reload);
    expect(reload).toHaveBeenCalledOnce();
    expect(cloud.startupGatewayOrigin()).toBe('https://discordia-gateway.onrender.com');

    vi.resetModules();
    const local = await import('./gatewayEnvironment');
    expect(local.selectedGateway).toBe('local');
    expect(local.startupGatewayOrigin()).toBe('http://localhost:18006');
    const localKeys = ['discordia.session', 'discordia.pin'].map(key =>
      local.gatewayStorageKey(key),
    );
    expect(new Set([...cloudKeys, ...localKeys]).size).toBe(4);
    expect(cloudKeys[0]).not.toBe('discordia.session');
    await local.selectGateway('render', reload);
    vi.resetModules();
    expect((await import('./gatewayEnvironment')).selectedGateway).toBe('render');
  });

  it('rejects unsafe configured hosts and preserves the non-Android setting', async () => {
    store.platform.OS = 'ios';
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'https://legacy.example');
    const gateway = await import('./gatewayEnvironment');
    expect(gateway.canSelectGateway).toBe(false);
    expect(gateway.startupGatewayOrigin()).toBe('https://legacy.example');
    expect(gateway.gatewayStorageKey('discordia.session')).toBe('discordia.session');
    expect(() => gateway.androidGatewayOrigins('http://render.example')).toThrow();
    expect(() =>
      gateway.androidGatewayOrigins(undefined, 'http://192.168.0.6:18006'),
    ).toThrow();
    expect(() =>
      gateway.androidGatewayOrigins(undefined, 'http://user@localhost:18006'),
    ).toThrow();
    expect(() =>
      gateway.androidGatewayOrigins(undefined, 'http://localhost:18006/secret'),
    ).toThrow();
  });

  it('does not silently fall back when the local Gateway is unreachable', async () => {
    store.read.mockReturnValue('local');
    const gateway = await import('./gatewayEnvironment');
    const fetch = vi.fn().mockRejectedValue(new Error('Connection refused'));
    const signal = new AbortController().signal;
    vi.stubGlobal('fetch', fetch);
    await expect(gateway.localGatewayAvailable(signal)).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledWith('http://localhost:18006/readyz', { signal });
    expect(gateway.selectedGateway).toBe('local');
    expect(store.write).not.toHaveBeenCalled();
  });

  it('restores the previous selection if JS cannot reload', async () => {
    const gateway = await import('./gatewayEnvironment');
    await expect(
      gateway.selectGateway('local', async () => {
        throw new Error('Unavailable');
      }),
    ).rejects.toThrow('Unavailable');
    expect(store.write).toHaveBeenNthCalledWith(
      1,
      'discordia.gatewayEnvironment',
      'local',
    );
    expect(store.write).toHaveBeenNthCalledWith(
      2,
      'discordia.gatewayEnvironment',
      'render',
    );
  });
});
