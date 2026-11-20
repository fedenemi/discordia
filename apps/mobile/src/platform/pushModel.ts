/**
 * Platform-neutral facts about call notifications, kept apart from `push.ts` so
 * they can be unit-tested without the native notification module.
 *
 * Notifications (the backend) sends an incoming call as a system-displayed FCM
 * notification on `discordia-calls` and, when ringing stops, a second one on
 * `discordia-call-status` with the same tag (the call id). Android replaces the
 * first with the second by itself, which is what stops the ring while the app is
 * closed. The ids below are that contract (push-notifications-v1); the app only
 * has to create the channels so their sound and importance exist on the device.
 */
export const CALLS_CHANNEL = 'discordia-calls';
export const CALL_STATUS_CHANNEL = 'discordia-call-status';

/**
 * Ring sound bundled into the APK by the expo-notifications plugin. A channel
 * sound plays once, so the file itself lasts about as long as the 30-second ring.
 */
export const RING_SOUND = 'discordia_ring.wav';

/** Vibration while ringing: wait, buzz, pause, buzz (milliseconds). */
export const RING_VIBRATION = [0, 700, 500, 700];

const FOREIGN_NOTIFICATION = 'expo-notifications://foreign_notifications';

/**
 * Tag of a notification the system displayed for us, read from the identifier
 * expo-notifications gives to notifications it did not build itself
 * (`expo-notifications://foreign_notifications?tag=<tag>&id=<n>`). Call notices
 * are tagged with their call id, so this is how one is recognised in the tray.
 * Anything else, including the app's own notifications, has no tag here.
 */
export function presentedTag(identifier: string): string | undefined {
  if (!identifier.startsWith(`${FOREIGN_NOTIFICATION}?`)) return undefined;
  const query = identifier.slice(FOREIGN_NOTIFICATION.length + 1);
  for (const pair of query.split('&')) {
    const [key, value = ''] = pair.split('=');
    if (key !== 'tag') continue;
    try {
      return decodeURIComponent(value) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Identifiers of the presented notifications that belong to one call. */
export function callNoticeIdentifiers(
  identifiers: readonly string[],
  callId: string,
): string[] {
  return identifiers.filter(identifier => presentedTag(identifier) === callId);
}
