import { normalizeApiBaseUrl } from '@discordia/shared';
export type WebConfig = Readonly<{ apiBaseUrl: string }>;
type Environment = Record<string, string | boolean | undefined>;
export function loadWebConfig(
  environment: Environment = import.meta.env,
): WebConfig {
  return {
    apiBaseUrl: normalizeApiBaseUrl(
      environment.VITE_API_BASE_URL,
      'VITE_API_BASE_URL',
    ),
  };
}

/** Public Firebase Web app identifiers plus the Web Push (VAPID) public key. */
export type WebPushConfig = Readonly<{
  firebase: Readonly<{
    apiKey: string;
    projectId: string;
    messagingSenderId: string;
    appId: string;
  }>;
  vapidKey: string;
}>;

/**
 * Read the optional Firebase Web configuration embedded at build time.
 *
 * These values identify the public Firebase Web app and are visible to every browser; they
 * are not credentials (the FCM service account stays in Notifications). Push is all or
 * nothing: when any value is missing the Web push controls stay hidden and no Firebase code
 * is loaded, so partially configured builds cannot register unusable tokens.
 */
export function loadWebPushConfig(
  environment: Environment = import.meta.env,
): WebPushConfig | undefined {
  const value = (name: string) => {
    const raw = environment[name];
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  };
  const apiKey = value('VITE_FIREBASE_API_KEY');
  const projectId = value('VITE_FIREBASE_PROJECT_ID');
  const messagingSenderId = value('VITE_FIREBASE_MESSAGING_SENDER_ID');
  const appId = value('VITE_FIREBASE_APP_ID');
  const vapidKey = value('VITE_FIREBASE_VAPID_KEY');
  if (!apiKey || !projectId || !messagingSenderId || !appId || !vapidKey)
    return undefined;
  return {
    firebase: { apiKey, projectId, messagingSenderId, appId },
    vapidKey,
  };
}
