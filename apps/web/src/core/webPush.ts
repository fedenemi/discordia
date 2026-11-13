import {
  isPushInstallationId,
  parsePushNotificationTarget,
  type PushNotificationsAdapter,
  type PushNotificationTarget,
} from '@discordia/shared';
import type { WebPushConfig } from './config';

/** Served from `public/` at the site root so its scope covers every app route. */
export const PUSH_SERVICE_WORKER_URL = '/push-sw.js';
/** Message the service worker posts after a notification click (see `public/push-sw.js`). */
export const PUSH_OPEN_MESSAGE = 'discordia.push.open';
const INSTALLATION_KEY = 'discordia.push.installationId';
const REGISTRATION_TIMEOUT_MS = 8_000;

export function webPushSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** Stored installation for this browser profile, if one was created before. */
export function readWebPushInstallationId(): string | undefined {
  try {
    const value = window.localStorage.getItem(INSTALLATION_KEY);
    return isPushInstallationId(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Create the browser-profile installation once. If storage is blocked the browser is not
 * registered at all: a fresh ID on every load would orphan a registration each time and
 * evict the user's real devices from Notifications' 10-device limit.
 */
function ensureInstallationId(): string | undefined {
  const existing = readWebPushInstallationId();
  if (existing) return existing;
  const created = crypto.randomUUID().toLowerCase();
  try {
    window.localStorage.setItem(INSTALLATION_KEY, created);
    return readWebPushInstallationId();
  } catch {
    return undefined;
  }
}

/**
 * Obtain this browser's FCM registration token with the app's own service worker.
 *
 * The Firebase SDK is loaded lazily, only for configured builds after permission is granted.
 * Passing our registration keeps Firebase from installing its default worker; ours handles
 * the data-only messages itself and never loads the SDK.
 */
async function obtainToken(config: WebPushConfig): Promise<string> {
  await navigator.serviceWorker.register(PUSH_SERVICE_WORKER_URL, {
    scope: '/',
    updateViaCache: 'none',
  });
  const registration = await navigator.serviceWorker.ready;
  const [{ getApps, initializeApp }, { getMessaging, getToken }] =
    await Promise.all([import('@firebase/app'), import('@firebase/messaging')]);
  const app = getApps()[0] ?? initializeApp(config.firebase);
  return getToken(getMessaging(app), {
    vapidKey: config.vapidKey,
    serviceWorkerRegistration: registration,
  });
}

/**
 * Bind this browser to the current login (`PUT .../push/devices/{installation_id}`).
 * Callers must already hold `granted` permission; repeating it refreshes the token binding.
 * Failures propagate so a user-initiated activation can report them; the silent startup
 * refresh ignores them and retries on the next login.
 */
export async function registerWebPushDevice(
  adapter: PushNotificationsAdapter,
  config: WebPushConfig,
): Promise<void> {
  const installationId = ensureInstallationId();
  if (!installationId) throw new Error('Push installation storage unavailable');
  const token = await obtainToken(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REGISTRATION_TIMEOUT_MS);
  try {
    await adapter.registerDevice(
      installationId,
      'web',
      token,
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

let pendingTarget: PushNotificationTarget | undefined;
const targetListeners = new Set<() => void>();

/**
 * Listen for notification clicks relayed by the service worker. Start this before the app
 * renders: a window opened by a click receives the message during startup, before login
 * restoration finishes, so the validated target is held until an authenticated view takes it.
 */
export function startWebPushOpenBridge(
  container: ServiceWorkerContainer | undefined = webPushSupported()
    ? navigator.serviceWorker
    : undefined,
): void {
  container?.addEventListener('message', (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { type?: unknown }).type !== PUSH_OPEN_MESSAGE
    )
      return;
    const target = parsePushNotificationTarget(
      (message as { data?: unknown }).data,
    );
    if (!target) return;
    pendingTarget = target;
    targetListeners.forEach((listener) => listener());
  });
}

export function takeWebPushTarget(): PushNotificationTarget | undefined {
  const target = pendingTarget;
  pendingTarget = undefined;
  return target;
}

export function subscribeWebPushTarget(listener: () => void): () => void {
  targetListeners.add(listener);
  return () => {
    targetListeners.delete(listener);
  };
}
