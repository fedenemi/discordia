/** Pending mentions are authorized sequence high-waters, never client counts.
 * Only refreshed snapshots clear them; read/mute writes cannot optimistically
 * remove an indicator. Membership replacement resets the comparison baseline.
 */
import {
  effectiveNotificationMode,
  notificationModeStable,
} from './notificationPreferences';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type NotificationAlertState,
} from './unread';

export type NotificationMentionState = Readonly<{
  membershipId: string;
  channelSequences: Readonly<Record<string, string>>;
}>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseNotificationMentionState(
  value: unknown,
  unreadChannelIds: readonly string[],
  alertState?: NotificationAlertState,
): NotificationMentionState | undefined {
  if (value === undefined) return undefined;
  const invalid = (): never => {
    throw new UnreadError('unexpected_response');
  };
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  const state = value as Record<string, unknown>;
  if (
    typeof state.membership_id !== 'string' ||
    !uuid.test(state.membership_id) ||
    !state.channel_sequences ||
    typeof state.channel_sequences !== 'object' ||
    Array.isArray(state.channel_sequences)
  )
    return invalid();
  const entries = Object.entries(state.channel_sequences);
  if (
    entries.length > 10_000 ||
    (alertState && alertState.membershipId !== state.membership_id)
  )
    return invalid();
  const visible = new Set(unreadChannelIds);
  for (const [id, sequence] of entries) {
    if (
      !uuid.test(id) ||
      !visible.has(id) ||
      typeof sequence !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n
    )
      return invalid();
  }
  return {
    membershipId: state.membership_id,
    channelSequences: Object.fromEntries(entries),
  };
}

export function hasPendingChannelMention(
  snapshot: ServerUnreadSnapshot | undefined,
  channelId: string,
): boolean {
  return snapshot?.mentionState?.channelSequences[channelId] !== undefined;
}
export function hasPendingServerMention(
  snapshot: ServerUnreadSnapshot | undefined,
): boolean {
  return Object.keys(snapshot?.mentionState?.channelSequences ?? {}).length > 0;
}

/** Only same-incarnation observations can announce new high-waters. An absent
 * per-channel baseline means no previously pending mention, unlike an absent
 * entire metadata object from an initial/legacy snapshot. Muting suppresses the
 * transient notice, while the original pending map remains untouched.
 */
export function hasNewNotificationMention(
  previous: ServerUnreadSnapshot | undefined,
  next: ServerUnreadSnapshot,
): boolean {
  const before = previous?.mentionState;
  const after = next.mentionState;
  const oldMute = previous?.alertState;
  const mute = next.alertState;
  if (
    !before ||
    !after ||
    before.membershipId !== after.membershipId ||
    !oldMute ||
    !mute ||
    oldMute.membershipId !== after.membershipId ||
    mute.membershipId !== after.membershipId ||
    oldMute.serverMuted ||
    mute.serverMuted
  )
    return false;
  return Object.entries(after.channelSequences).some(
    ([id, seq]) =>
      notificationModeStable(oldMute, mute, id) &&
      effectiveNotificationMode(mute.preferences, id) !== 'none' &&
      !oldMute.mutedChannelIds.includes(id) &&
      !mute.mutedChannelIds.includes(id) &&
      BigInt(seq) > BigInt(before.channelSequences[id] ?? '0'),
  );
}
