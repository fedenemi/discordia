import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  createGatewayPushNotificationsAdapter,
  deletePushDeviceBeforeLogout,
  isPushInstallationId,
  type PushNotificationsAdapter,
} from '@discordia/shared';

import { loadMobileConfig } from './config';

/** Android channel named by Notifications' FCM `notification.channel_id`. */
export const PUSH_CHANNEL_ID = 'discordia-activity';
const INSTALLATION_KEY = 'discordia.push-installation-id';
const REGISTRATION_TIMEOUT_MS = 8_000;

let adapter: PushNotificationsAdapter | undefined;
/** Created on first use so importing this module never reads configuration. */
export function mobilePushAdapter(): PushNotificationsAdapter {
  adapter ??= createGatewayPushNotificationsAdapter(loadMobileConfig());
  return adapter;
}

/**
 * True only for Android builds that embedded a Firebase `google-services.json`
 * (`app.config.js` sets `extra.pushNotifications` from GOOGLE_SERVICES_JSON). Without it the
 * native FCM client cannot issue tokens, so the app neither prompts nor shows push controls.
 */
export function mobilePushConfigured(): boolean {
  return (
    Platform.OS === 'android' && Constants.expoConfig?.extra?.pushNotifications === true
  );
}

export async function readMobilePushInstallationId(): Promise<string | undefined> {
  try {
    const value = await SecureStore.getItemAsync(INSTALLATION_KEY);
    return isPushInstallationId(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One installation ID per app install, kept in the secure store across logins so a later
 * account replaces the earlier binding (Notifications deletes the previous user's binding).
 * If it cannot be stored nothing is registered, which avoids orphaned device rows.
 */
async function ensureInstallationId(): Promise<string | undefined> {
  const existing = await readMobilePushInstallationId();
  if (existing) return existing;
  try {
    await SecureStore.setItemAsync(INSTALLATION_KEY, randomUUID().toLowerCase());
  } catch {
    return undefined;
  }
  return readMobilePushInstallationId();
}

/** Bind the native FCM token to the current login; repeating it refreshes the binding. */
export async function registerMobilePushToken(token: string): Promise<void> {
  const installationId = await ensureInstallationId();
  if (!installationId) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REGISTRATION_TIMEOUT_MS);
  try {
    await mobilePushAdapter().registerDevice(
      installationId,
      'android',
      token,
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Best-effort, bounded unregistration that logout awaits before revoking the session. */
export async function unregisterMobilePushDevice(): Promise<void> {
  const installationId = await readMobilePushInstallationId();
  if (!installationId) return;
  await deletePushDeviceBeforeLogout(mobilePushAdapter(), installationId);
}
