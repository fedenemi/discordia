import {
  deletePushDeviceBeforeLogout,
  parsePushNotificationTarget,
  type PushNotificationsAdapter,
  type PushNotificationTarget,
} from '@discordia/shared';

const INSTALLATION_KEY = 'discordia.pushInstallation';
const WORKER_URL = '/push-sw.js';
/** Message type the service worker posts when a notification is clicked. */
const OPEN_MESSAGE = 'discordia.push.open';

export type PushConfig = Readonly<{
  apiKey: string;
  projectId: string;
  messagingSenderId: string;
  appId: string;
  vapidKey: string;
}>;

/** Public Firebase Web values from the build; `undefined` if any is missing. */
export function readPushConfig(
  env: ImportMetaEnv = import.meta.env,
): PushConfig | undefined {
  const config = {
    apiKey: env.VITE_FIREBASE_API_KEY?.trim() ?? '',
    projectId: env.VITE_FIREBASE_PROJECT_ID?.trim() ?? '',
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() ?? '',
    appId: env.VITE_FIREBASE_APP_ID?.trim() ?? '',
    vapidKey: env.VITE_FIREBASE_VAPID_KEY?.trim() ?? '',
  };
  return Object.values(config).every(Boolean) ? config : undefined;
}

/** Obtains the FCM registration token for this browser. */
export type TokenProvider = (
  config: PushConfig,
  registration: ServiceWorkerRegistration,
) => Promise<string>;

/**
 * Firebase is imported only here and only when a token is needed, so a build
 * without push configuration never downloads it.
 */
const firebaseToken: TokenProvider = async (config, registration) => {
  const [{ initializeApp }, { getMessaging, getToken }] = await Promise.all([
    import('@firebase/app'),
    import('@firebase/messaging'),
  ]);
  const { vapidKey, ...options } = config;
  return getToken(getMessaging(initializeApp(options)), {
    vapidKey,
    serviceWorkerRegistration: registration,
  });
};

function browserSupportsPush(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** A stable id for this browser profile, created on first use. */
function installationId(): string {
  const saved = localStorage.getItem(INSTALLATION_KEY);
  if (saved) return saved;
  const created = crypto.randomUUID().toLowerCase();
  localStorage.setItem(INSTALLATION_KEY, created);
  return created;
}

export type WebPush = Readonly<{
  /** False without build configuration or browser support: hide the controls. */
  available: boolean;
  permission(): NotificationPermission;
  /** Ask for permission (must run from a user gesture) and register. */
  enable(): Promise<boolean>;
  /** Register again without asking, when permission was granted earlier. */
  resume(): Promise<void>;
  /** Remove this browser's device before the session is revoked. */
  forget(): Promise<void>;
  /** Listen for a clicked notification's destination. */
  onOpen(listener: (target: PushNotificationTarget) => void): () => void;
}>;

/**
 * Browser push for this installation. The server owns delivery and the
 * account-wide switch; this module only registers the device, asks for the
 * browser permission when the user chooses to, and reports which notification
 * was clicked. Registration failures are swallowed on the silent path because
 * push is optional and must never block sign-in.
 */
export function createWebPush(
  adapter: PushNotificationsAdapter,
  config: PushConfig | undefined = readPushConfig(),
  token: TokenProvider = firebaseToken,
): WebPush {
  const available = Boolean(config) && browserSupportsPush();

  async function register(): Promise<void> {
    if (!config) return;
    const registration = await navigator.serviceWorker.register(WORKER_URL);
    const value = await token(config, registration);
    const controller = new AbortController();
    await adapter.registerDevice(
      installationId(),
      'web',
      value,
      controller.signal,
    );
  }

  return {
    available,
    permission: () => (available ? Notification.permission : 'denied'),
    async enable() {
      if (!available) return false;
      if ((await Notification.requestPermission()) !== 'granted') return false;
      await register();
      return true;
    },
    async resume() {
      if (!available || Notification.permission !== 'granted') return;
      await register().catch(() => undefined);
    },
    async forget() {
      const id = available ? localStorage.getItem(INSTALLATION_KEY) : null;
      if (id) await deletePushDeviceBeforeLogout(adapter, id);
    },
    onOpen(listener) {
      if (!available) return () => undefined;
      const onMessage = (event: MessageEvent) => {
        if (event.data?.type !== OPEN_MESSAGE) return;
        // The worker forwards raw data; only a well-formed target navigates.
        const target = parsePushNotificationTarget(event.data.data);
        if (target) listener(target);
      };
      navigator.serviceWorker.addEventListener('message', onMessage);
      return () =>
        navigator.serviceWorker.removeEventListener('message', onMessage);
    },
  };
}
