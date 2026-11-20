import {
  deletePushDeviceBeforeLogout,
  isPushInstallationId,
  parsePushNotificationTarget,
  type PushNotificationTarget,
} from '@discordia/shared';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useRef } from 'react';

import {
  CALL_STATUS_CHANNEL,
  CALLS_CHANNEL,
  RING_SOUND,
  RING_VIBRATION,
  callNoticeIdentifiers,
} from './pushModel';
import { pushAdapter } from './services';

const INSTALLATION_KEY = 'discordia.push.installation';

/**
 * Push exists only in builds made with a Firebase `google-services.json`; the
 * app config records that in `extra.pushNotifications`. Every entry point here
 * checks it, so a build without Firebase never asks for a token or a permission.
 */
export const pushConfigured = Constants.expoConfig?.extra?.pushNotifications === true;

/** Adapter for the settings toggle; undefined hides the control entirely. */
export const pushSettingsAdapter = pushConfigured ? pushAdapter : undefined;

/**
 * Stable id of this app installation for Notifications. It is random, lives in
 * the secure store and is not tied to the account: the server maps it to
 * whoever is signed in when the device registers.
 */
async function installationId(): Promise<string> {
  const saved = await SecureStore.getItemAsync(INSTALLATION_KEY);
  if (isPushInstallationId(saved)) return saved;
  const created = Crypto.randomUUID();
  await SecureStore.setItemAsync(INSTALLATION_KEY, created);
  return created;
}

async function register(token: string, signal: AbortSignal): Promise<void> {
  if (!token) return;
  await pushAdapter.registerDevice(await installationId(), 'android', token, signal);
}

/** Ask once for permission and return the FCM token, or nothing if refused. */
async function deviceToken(): Promise<string | undefined> {
  const current = await Notifications.getPermissionsAsync();
  const granted =
    current.granted || (await Notifications.requestPermissionsAsync()).granted;
  if (!granted) return undefined;
  const token = await Notifications.getDevicePushTokenAsync();
  return typeof token.data === 'string' ? token.data : undefined;
}

/**
 * Create the two channels call notifications arrive on. The backend names them
 * in the FCM message and Android shows the notification itself, so the app's
 * only part is that they exist with the right behaviour: the incoming-call
 * channel is as intrusive as Android allows and rings with the bundled sound,
 * and the channel for the notice that replaces it is silent, so stopping a ring
 * never makes another sound. Android keeps a channel's sound and importance
 * from its first creation (the user owns them afterwards); calling this again
 * only refreshes the names.
 */
async function ensureCallChannels(): Promise<void> {
  await Notifications.setNotificationChannelAsync(CALLS_CHANNEL, {
    name: 'Llamadas entrantes',
    description: 'Suena cuando te llaman y la app no está abierta.',
    importance: Notifications.AndroidImportance.MAX,
    sound: RING_SOUND,
    vibrationPattern: RING_VIBRATION,
    enableVibrate: true,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    audioAttributes: {
      usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE,
      contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    },
  });
  await Notifications.setNotificationChannelAsync(CALL_STATUS_CHANNEL, {
    name: 'Llamadas perdidas y finalizadas',
    description: 'Avisa en silencio cuando una llamada dejó de sonar.',
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    enableVibrate: false,
  });
}

/**
 * Remove the tray notifications of a call the app is now showing itself. A ring
 * that arrived while the app was hidden would otherwise keep sounding over the
 * in-app incoming-call screen after the user opened the app from its icon. Only
 * notices tagged with this call are touched; a missed-call notice of another
 * call stays until the user reads it.
 */
export async function dismissCallNotices(callId: string): Promise<void> {
  if (!pushConfigured) return;
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    const identifiers = callNoticeIdentifiers(
      shown.map(notification => notification.request.identifier),
      callId,
    );
    await Promise.all(
      identifiers.map(identifier => Notifications.dismissNotificationAsync(identifier)),
    );
  } catch {
    // The tray is not the app's state: a failure here leaves a notice, nothing else.
  }
}

/**
 * Register this device for the signed-in session and keep the registration
 * current when FCM rotates the token. Failures are silent: push is an extra
 * channel and must never block or interrupt the app.
 */
export function usePushRegistration(sessionKey: string | undefined): void {
  useEffect(() => {
    if (!pushConfigured || !sessionKey) return;
    void ensureCallChannels().catch(() => undefined);
    const controller = new AbortController();
    void deviceToken()
      .then(token => (token ? register(token, controller.signal) : undefined))
      .catch(() => undefined);
    const rotation = Notifications.addPushTokenListener(token => {
      if (typeof token.data !== 'string') return;
      void register(token.data, controller.signal).catch(() => undefined);
    });
    return () => {
      controller.abort();
      rotation.remove();
    };
  }, [sessionKey]);
}

/**
 * Remove this device's registration while the session can still authorise it.
 * Called before the session is revoked on logout, so the next person using the
 * phone does not receive the previous account's notifications.
 */
export async function forgetPushDevice(): Promise<void> {
  if (!pushConfigured) return;
  try {
    const saved = await SecureStore.getItemAsync(INSTALLATION_KEY);
    await deletePushDeviceBeforeLogout(
      pushAdapter,
      isPushInstallationId(saved) ? saved : undefined,
    );
  } catch {
    // Logout continues; the server also drops devices of revoked sessions.
  }
}

function targetOf(
  response: Notifications.NotificationResponse | null,
): PushNotificationTarget | undefined {
  return parsePushNotificationTarget(response?.notification.request.content.data);
}

/**
 * Open the destination of a tapped notification, including the one that
 * launched the app. The payload carries identifiers only; the destination's own
 * owner authorises the view again, so a forged payload opens nothing.
 *
 * Each tap is delivered once. `open` usually changes identity when it navigates
 * (it closes over the conversation list), and the last response stays readable
 * for the life of the process, so re-reading it whenever `open` changed opened
 * the same notification in a loop until React aborted the render.
 */
export function usePushNavigation(open: (target: PushNotificationTarget) => void): void {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  }, [open]);
  useEffect(() => {
    if (!pushConfigured) return;
    let handled: string | undefined;
    const deliver = (response: Notifications.NotificationResponse | null) => {
      const id = response?.notification.request.identifier;
      const target = targetOf(response);
      if (!target || id === handled) return;
      handled = id;
      latest.current(target);
    };
    deliver(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(deliver);
    return () => subscription.remove();
  }, []);
}
