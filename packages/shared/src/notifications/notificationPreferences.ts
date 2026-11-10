import type { NotificationAlertState } from './unread';
export type NotificationMode = 'all' | 'mentions' | 'none';
export type NotificationPreferences = Readonly<{
  server: NotificationMode;
  channels: Readonly<Record<string, NotificationMode>>;
}>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function isNotificationMode(value: unknown): value is NotificationMode {
  return value === 'all' || value === 'mentions' || value === 'none';
}
/** Omitted fields identify a legacy API; partial or invalid policy must not enable alerts. */
export function parseNotificationPreferences(
  value: Record<string, unknown>,
): NotificationPreferences | undefined {
  if (
    value.server_preference === undefined &&
    value.channel_preferences === undefined
  )
    return undefined;
  const channels = value.channel_preferences;
  if (
    !isNotificationMode(value.server_preference) ||
    !channels ||
    typeof channels !== 'object' ||
    Array.isArray(channels)
  )
    throw new Error('Invalid notification policy');
  const entries = Object.entries(channels);
  if (
    entries.length > 10_000 ||
    entries.some(([id, mode]) => !uuid.test(id) || !isNotificationMode(mode))
  )
    throw new Error('Invalid notification policy');
  return {
    server: value.server_preference,
    channels: Object.fromEntries(entries),
  };
}
/** Channel overrides precede server choices. An absent override inherits; legacy default is all. */
export function effectiveNotificationMode(
  preferences: NotificationPreferences | undefined,
  channelId: string,
): NotificationMode {
  return preferences?.channels[channelId] ?? preferences?.server ?? 'all';
}
/** Policy changes establish a quiet baseline rather than replaying history after an override. */
export function notificationModeStable(
  before: NotificationAlertState,
  after: NotificationAlertState,
  id: string,
): boolean {
  return (
    !!before.preferences === !!after.preferences &&
    effectiveNotificationMode(before.preferences, id) ===
      effectiveNotificationMode(after.preferences, id)
  );
}
