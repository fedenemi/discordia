import { hasPendingChannelMention, type ServerUnreadSnapshot } from '@discordia/shared';

export type ServerBadge = Readonly<{ unread: boolean; mentions: number }>;
export type ChannelBadge = Readonly<{
  unread: boolean;
  mentioned: boolean;
  muted: boolean;
}>;

function isChannelMuted(snapshot: ServerUnreadSnapshot | undefined, channelId: string) {
  const alert = snapshot?.alertState;
  return Boolean(alert?.serverMuted || alert?.mutedChannelIds.includes(channelId));
}

/**
 * What a channel row shows. Muting hides the plain unread marker, because that
 * is what muting asks for, but never a pending mention: someone addressed this
 * person directly and the server still records it as pending.
 */
export function channelBadge(
  snapshot: ServerUnreadSnapshot | undefined,
  channelId: string,
): ChannelBadge {
  const muted = isChannelMuted(snapshot, channelId);
  return {
    muted,
    mentioned: hasPendingChannelMention(snapshot, channelId),
    unread: !muted && Boolean(snapshot?.unreadChannelIds.includes(channelId)),
  };
}

/**
 * What a server icon shows: an unread pill when any unmuted channel has
 * activity, and the number of channels with a pending mention.
 */
export function serverBadge(snapshot: ServerUnreadSnapshot | undefined): ServerBadge {
  if (!snapshot) return { unread: false, mentions: 0 };
  return {
    unread: snapshot.unreadChannelIds.some(id => !isChannelMuted(snapshot, id)),
    mentions: Object.keys(snapshot.mentionState?.channelSequences ?? {}).length,
  };
}
