import * as Crypto from 'expo-crypto';

/**
 * Hermes has no Web Crypto. Shared code creates idempotency keys with
 * `globalThis.crypto.randomUUID()` (message sends, attachment uploads, presence
 * and live subscriptions), so the native runtime gets the two functions it
 * needs from the platform's cryptographically secure generator. This module is
 * imported once, before any screen, and never replaces an existing
 * implementation.
 */
type MutableCrypto = {
  randomUUID?: () => string;
  getRandomValues?: <T extends ArrayBufferView | null>(array: T) => T;
};

const target = globalThis as unknown as { crypto?: MutableCrypto };
target.crypto ??= {};
target.crypto.randomUUID ??= () => Crypto.randomUUID();
target.crypto.getRandomValues ??= array =>
  Crypto.getRandomValues(array as never) as typeof array;
