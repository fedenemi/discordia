import {
  clearActiveSession,
  createGatewayGoogleLogin,
  createGatewayPasswordRecovery,
  createGatewayPlatformStatusReader,
  createGatewayProfileReader,
  createPersistentGatewaySession,
  createSessionFetch,
  createSessionRefresh,
  expireActiveSession,
  forgetExpiredSession,
  isValidDeviceCredential,
  normalizeApiBaseUrl,
  type PersistentSessionRecord,
  type PinCredentialPersistence,
  type PinCredentialRecord,
  type SessionPersistence,
} from '@discordia/shared';
import * as SecureStore from 'expo-secure-store';

import { gatewayStorageKey, startupGatewayOrigin } from './gatewayEnvironment';
import { createGoogleProofProvider } from './googleProof';

/** The only backend the app talks to. Missing configuration fails at startup. */
export const apiBaseUrl = normalizeApiBaseUrl(startupGatewayOrigin(), 'Gateway origin');
const SESSION_KEY = gatewayStorageKey('discordia.session', apiBaseUrl);
const PIN_KEY = gatewayStorageKey('discordia.pin', apiBaseUrl);

function hasUser(value: { user?: { email?: unknown; displayName?: unknown } }) {
  return (
    typeof value.user?.email === 'string' && typeof value.user?.displayName === 'string'
  );
}

function isSessionRecord(value: unknown): value is PersistentSessionRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<PersistentSessionRecord>;
  return typeof record.refreshToken === 'string' && hasUser(record);
}

function isPinRecord(value: unknown): value is PinCredentialRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<PinCredentialRecord>;
  return (
    typeof record.deviceCredential === 'string' &&
    isValidDeviceCredential(record.deviceCredential) &&
    typeof record.account?.userId === 'string' &&
    hasUser(record.account)
  );
}

/**
 * One JSON record in the Android Keystore-backed secure store. An unreadable or
 * malformed entry reads as "nothing saved" instead of throwing, so a damaged
 * entry cannot lock the user out of the sign-in screen.
 */
function secureRecord<T>(key: string, isValid: (value: unknown) => value is T) {
  return {
    async read(): Promise<T | undefined> {
      const raw = await SecureStore.getItemAsync(key);
      if (!raw) return undefined;
      try {
        const parsed: unknown = JSON.parse(raw);
        return isValid(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    },
    write: (record: T) => SecureStore.setItemAsync(key, JSON.stringify(record)),
    clear: () => SecureStore.deleteItemAsync(key),
  };
}

/**
 * The refresh token is the saved login on a native client (there is no HttpOnly
 * cookie), and the PIN device credential lets a short PIN stand in for the
 * password on this device only. Neither may reach plain storage or logs.
 */
export const sessionPersistence: SessionPersistence = secureRecord(
  SESSION_KEY,
  isSessionRecord,
);
const pinPersistence: PinCredentialPersistence = secureRecord(PIN_KEY, isPinRecord);

export const gatewaySession = createPersistentGatewaySession({
  apiBaseUrl,
  persistence: sessionPersistence,
  pinPersistence,
  profileReader: createGatewayProfileReader(apiBaseUrl),
});

export const recovery = createGatewayPasswordRecovery(apiBaseUrl);

/**
 * A rejected credential ends the login as expired, not as a plain sign-out, so
 * the sign-in screen can say why and the open channel is kept for the return.
 */
export const sessionRefresh = createSessionRefresh({
  refresh: gatewaySession.refresh,
  onInvalid: () => {
    expireActiveSession();
    void gatewaySession.clearLocal();
  },
});

/**
 * Every signed-in Gateway call goes through this `fetch`, so the first request
 * the Gateway rejects renews the session or ends it instead of waiting for the
 * scheduled renewal. Login, refresh and logout keep the plain `fetch`: they
 * are the calls that establish or end the session.
 */
export const sessionFetch = createSessionFetch({
  refreshNow: sessionRefresh.refreshNow,
});

export const readPlatformStatus = createGatewayPlatformStatusReader(
  apiBaseUrl,
  sessionFetch,
);

const googleClientId = process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID?.trim();

/** Undefined when no Google client is configured, which hides the button. */
export const googleLogin = googleClientId
  ? createGatewayGoogleLogin({
      apiBaseUrl,
      delivery: 'body',
      proofProvider: createGoogleProofProvider(googleClientId),
      activate: gatewaySession.acceptSession,
    })
  : undefined;

/**
 * Leave the app. Local state is cleared even if revocation fails, because the
 * user asked to leave this device; the server session then expires on its own.
 * The PIN link is kept: it is what lets the same person come back with a PIN.
 */
export async function logOut(): Promise<void> {
  try {
    await gatewaySession.logout();
  } catch {
    await gatewaySession.clearLocal().catch(() => undefined);
  } finally {
    // Requests still in flight see the revoked session and may report it as
    // expired; leaving on purpose must not show that notice or resume a place.
    forgetExpiredSession();
    clearActiveSession();
  }
}
