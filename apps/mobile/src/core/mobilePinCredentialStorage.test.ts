import { describe, expect, it, vi } from 'vitest';

import { createMobilePinCredentialStorage } from './mobilePinCredentialStorage';

vi.mock('expo-secure-store', () => ({}));

const key = 'discordia.mobile-pin-credential';
const record = {
  account: {
    userId: '00000000-0000-4000-8000-000000000001',
    user: { email: 'pin@example.test', displayName: 'PIN user' },
  },
  deviceCredential: 'A'.repeat(43),
};

function createSecureStore(initialValue: string | null = null, available = true) {
  let value = initialValue;
  return {
    deleteItemAsync: vi.fn(async () => {
      value = null;
    }),
    getItemAsync: vi.fn(async () => value),
    isAvailableAsync: vi.fn(async () => available),
    setItemAsync: vi.fn(async (_key: string, next: string) => {
      value = next;
    }),
  };
}

describe('Mobile PIN credential storage', () => {
  it('uses a separate SecureStore key and never persists PIN digits', async () => {
    const secureStore = createSecureStore();
    const storage = createMobilePinCredentialStorage(secureStore);

    await storage.write(record);

    await expect(storage.read()).resolves.toEqual(record);
    expect(secureStore.setItemAsync).toHaveBeenCalledWith(key, JSON.stringify(record));
    expect(JSON.stringify(record)).not.toContain('123456');
    expect(key).not.toBe('discordia.mobile-session');
  });

  it.each([
    '{bad json',
    JSON.stringify({ ...record, pin: '123456' }),
    JSON.stringify({ ...record, deviceCredential: 'too-short' }),
    JSON.stringify({ account: record.account }),
    JSON.stringify({
      ...record,
      account: { ...record.account, user: { email: '', displayName: 'User' } },
    }),
  ])('deletes corrupt or secret-bearing local values', async serialized => {
    const secureStore = createSecureStore(serialized);
    const storage = createMobilePinCredentialStorage(secureStore);

    await expect(storage.read()).resolves.toBeUndefined();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(key);
  });

  it('offers no PIN entry when SecureStore is unavailable', async () => {
    const secureStore = createSecureStore(JSON.stringify(record), false);
    const storage = createMobilePinCredentialStorage(secureStore);

    await expect(storage.read()).resolves.toBeUndefined();
    await expect(storage.write(record)).rejects.toThrow('unavailable');
    expect(secureStore.getItemAsync).not.toHaveBeenCalled();
  });

  it('propagates read errors so login can fall back safely', async () => {
    const secureStore = createSecureStore();
    secureStore.getItemAsync.mockRejectedValue(new Error('keystore failure'));
    const storage = createMobilePinCredentialStorage(secureStore);

    await expect(storage.read()).rejects.toThrow('keystore failure');
  });
});
