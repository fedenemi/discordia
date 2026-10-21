import * as SecureStore from 'expo-secure-store';

import {
  isValidDeviceCredential,
  type PinCredentialPersistence,
  type PinCredentialRecord,
} from '@discordia/shared';

const MOBILE_PIN_CREDENTIAL_KEY = 'discordia.mobile-pin-credential';

type SecureStoreAdapter = Readonly<{
  deleteItemAsync(key: string): Promise<void>;
  getItemAsync(key: string): Promise<string | null>;
  isAvailableAsync(): Promise<boolean>;
  setItemAsync(key: string, value: string): Promise<void>;
}>;

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join() === [...keys].sort().join();
}

function isPinCredentialRecord(value: unknown): value is PinCredentialRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (
    !hasExactKeys(record, ['account', 'deviceCredential']) ||
    typeof record.deviceCredential !== 'string' ||
    !isValidDeviceCredential(record.deviceCredential) ||
    typeof record.account !== 'object' ||
    record.account === null ||
    Array.isArray(record.account)
  ) {
    return false;
  }

  const account = record.account as Record<string, unknown>;
  if (
    !hasExactKeys(account, ['userId', 'user']) ||
    typeof account.userId !== 'string' ||
    !account.userId ||
    typeof account.user !== 'object' ||
    account.user === null ||
    Array.isArray(account.user)
  ) {
    return false;
  }

  const user = account.user as Record<string, unknown>;
  return (
    hasExactKeys(user, ['displayName', 'email']) &&
    typeof user.email === 'string' &&
    user.email.length > 0 &&
    typeof user.displayName === 'string' &&
    user.displayName.length > 0
  );
}

/**
 * Keep the opaque installation credential under its own SecureStore key. The
 * PIN is deliberately absent from this schema, while strict parsing deletes
 * corrupt or legacy values instead of letting them reach the public login.
 */
export function createMobilePinCredentialStorage(
  secureStore: SecureStoreAdapter = SecureStore,
): PinCredentialPersistence {
  const clear = () => secureStore.deleteItemAsync(MOBILE_PIN_CREDENTIAL_KEY);

  return {
    clear,
    async read() {
      if (!(await secureStore.isAvailableAsync())) return undefined;
      const serialized = await secureStore.getItemAsync(MOBILE_PIN_CREDENTIAL_KEY);
      if (!serialized) return undefined;

      try {
        const record: unknown = JSON.parse(serialized);
        if (isPinCredentialRecord(record)) return record;
      } catch {
        // Invalid local data is deleted below and never used as a credential.
      }

      await clear();
      return undefined;
    },
    async write(record) {
      if (!(await secureStore.isAvailableAsync())) {
        throw new Error('SecureStore is unavailable.');
      }
      await secureStore.setItemAsync(MOBILE_PIN_CREDENTIAL_KEY, JSON.stringify(record));
    },
  };
}

export const mobilePinCredentialStorage = createMobilePinCredentialStorage();
