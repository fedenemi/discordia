import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import {
  parsePushNotificationTarget,
  useAuthSession,
  useOptionalDirectSession,
  type DirectSession,
  type PushNotificationTarget,
} from '@discordia/shared';

import {
  mobilePushConfigured,
  PUSH_CHANNEL_ID,
  registerMobilePushToken,
} from '../../core/mobilePushDevice';
import { openDirect } from '../directMessages/DirectSession';

/**
 * Notifications cannot know whether the app is open, so the client suppresses OS notices while
 * it is in the foreground; the in-app unread and mention indicators already cover that case.
 * Background or closed apps get the system-displayed FCM notification.
 */
const foregroundHandler: Notifications.NotificationHandler = {
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
};

/**
 * Prepare this device after login. The channel must exist before Android 13+ can show the
 * permission prompt, and the prompt appears only while permission is still undetermined.
 * Returns the native FCM token when notifications are allowed.
 */
async function enableDevicePush(): Promise<string | undefined> {
  await Notifications.setNotificationChannelAsync(PUSH_CHANNEL_ID, {
    name: 'Menciones y mensajes directos',
    importance: Notifications.AndroidImportance.HIGH,
  });
  let permission = await Notifications.getPermissionsAsync();
  if (
    permission.status === Notifications.PermissionStatus.UNDETERMINED &&
    permission.canAskAgain
  )
    permission = await Notifications.requestPermissionsAsync();
  if (permission.status !== Notifications.PermissionStatus.GRANTED) return undefined;
  const token = await Notifications.getDevicePushTokenAsync();
  return typeof token.data === 'string' ? token.data : undefined;
}

/** Reuse the notification center's destinations; their owners authorize the view again. */
function openTarget(target: PushNotificationTarget, direct: DirectSession | null) {
  if (target.kind === 'mention') {
    router.replace({
      pathname: '/home',
      params: { server: target.serverId, channel: target.channelId, view: undefined },
    });
    return;
  }
  direct?.select({ userId: target.authorId, name: 'Usuario' });
  openDirect();
}

/**
 * Login-scoped Android push effects, mounted once above navigation.
 *
 * Each login registers the installation's native FCM token and re-registers whenever FCM
 * rotates it. A tap (live listener or the last response from a cold start) opens the mention
 * or direct conversation once a login exists; handled responses are cleared so a later login
 * cannot replay them. Builds without Firebase configuration skip registration entirely.
 */
export function MobilePushNotifications() {
  const { session, user } = useAuthSession();
  const key =
    session && user ? `${session.identity.userId}:${session.identity.sessionId}` : '';
  const direct = useOptionalDirectSession();
  const handled = useRef(new Set<string>());

  useEffect(() => {
    Notifications.setNotificationHandler(foregroundHandler);
  }, []);

  useEffect(() => {
    if (!key || !mobilePushConfigured()) return;
    let active = true;
    const register = (token: string | undefined) => {
      if (active && token) void registerMobilePushToken(token).catch(() => undefined);
    };
    void enableDevicePush().then(register, () => undefined);
    const subscription = Notifications.addPushTokenListener(token =>
      register(typeof token.data === 'string' ? token.data : undefined),
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, [key]);

  useEffect(() => {
    if (!key) return;
    const open = (response: Notifications.NotificationResponse | null) => {
      if (response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const id = response.notification.request.identifier;
      if (handled.current.has(id)) return;
      handled.current.add(id);
      void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      const target = parsePushNotificationTarget(
        response.notification.request.content.data,
      );
      if (target) openTarget(target, direct);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    void Notifications.getLastNotificationResponseAsync().then(open, () => undefined);
    return () => subscription.remove();
  }, [key, direct]);

  return null;
}
