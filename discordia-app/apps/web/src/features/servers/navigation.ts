import {
  effectiveNotificationMode,
  hasPendingChannelMention,
  hasPendingServerMention,
  type NavigationOrderMove,
  type NotificationMode,
  type ServerChannel,
  type ServerDetail,
  type ServerSummary,
  type ServerUnreadSnapshot,
} from '@discordia/shared';

import type { ListCategory, ListChannel } from '../../shell/ChannelList';
import type { RailServer } from '../../shell/ServerRail';

type Snapshots = Readonly<Record<string, ServerUnreadSnapshot | undefined>>;

/** Rail entries with each server's unread and mention state. */
export function railServers(
  servers: readonly ServerSummary[],
  snapshots: Snapshots,
): RailServer[] {
  return servers.map((server) => {
    const snapshot = snapshots[server.id];
    const muted = snapshot?.alertState?.serverMuted === true;
    return {
      id: server.id,
      name: server.name,
      iconUrl: server.iconUrl,
      // A muted server keeps its mention badge but loses the unread pill.
      unread: !muted && snapshot?.hasUnread === true,
      mentioned: hasPendingServerMention(snapshot),
    };
  });
}

function byPosition<T extends { position: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.position - b.position);
}

function listChannel(
  channel: ServerChannel,
  snapshot: ServerUnreadSnapshot | undefined,
): ListChannel {
  const alert = snapshot?.alertState;
  const muted =
    alert?.serverMuted === true ||
    alert?.mutedChannelIds.includes(channel.id) === true;
  return {
    id: channel.id,
    name: channel.name,
    kind: channel.kind,
    muted,
    unread: !muted && snapshot?.unreadChannelIds.includes(channel.id) === true,
    mentioned: hasPendingChannelMention(snapshot, channel.id),
  };
}

/**
 * Group a server's channels for the sidebar: the uncategorised "General" group
 * first, then categories in their stored order, each with its channels sorted
 * by position. An empty category is kept so it can receive a channel.
 */
export function groupChannels(
  detail: ServerDetail,
  snapshot?: ServerUnreadSnapshot,
): ListCategory[] {
  const inGroup = (categoryId: string | null) =>
    byPosition(
      detail.channels.filter(
        (channel) => (channel.categoryId ?? null) === categoryId,
      ),
    ).map((channel) => listChannel(channel, snapshot));
  return [
    { id: null, name: 'General', channels: inGroup(null) },
    ...byPosition(detail.categories).map((category) => ({
      id: category.id,
      name: category.name,
      channels: inGroup(category.id),
    })),
  ];
}

/** Every channel in sidebar order, for keyboard navigation and search. */
export function flatChannels(categories: readonly ListCategory[]) {
  return categories.flatMap((category) => category.channels);
}

/** Wrap-around neighbour for Alt+↑/↓ style navigation. */
export function neighbour<T extends { id: string }>(
  items: readonly T[],
  currentId: string | undefined,
  step: 1 | -1,
): T | undefined {
  if (items.length === 0) return undefined;
  const index = items.findIndex((item) => item.id === currentId);
  if (index < 0) return step === 1 ? items[0] : items.at(-1);
  return items[(index + step + items.length) % items.length];
}

/**
 * The ordering command for dropping `channelId` at `index` of a category.
 * Servers numbers positions after removing the moved channel, so a drop below
 * the channel's current place in the same group is one position lower than the
 * visual index. Returns `undefined` when nothing would change.
 */
export function channelMove(
  categories: readonly ListCategory[],
  channelId: string,
  categoryId: string | null,
  index: number,
): NavigationOrderMove | undefined {
  const target = categories.find((category) => category.id === categoryId);
  if (!target) return undefined;
  const current = target.channels.findIndex((item) => item.id === channelId);
  const position = current >= 0 && current < index ? index - 1 : index;
  if (current >= 0 && current === position) return undefined;
  return {
    resourceType: 'channel',
    resourceId: channelId,
    categoryId,
    position: Math.max(0, Math.min(position, target.channels.length)),
  };
}

/** The ordering command for moving a category by one place, if possible. */
export function categoryMove(
  categories: readonly ListCategory[],
  categoryId: string,
  step: 1 | -1,
): NavigationOrderMove | undefined {
  // The General group is not a stored category and never moves.
  const stored = categories.filter((category) => category.id !== null);
  const index = stored.findIndex((category) => category.id === categoryId);
  const position = index + step;
  if (index < 0 || position < 0 || position >= stored.length) return undefined;
  return { resourceType: 'category', resourceId: categoryId, position };
}

export const NOTIFICATION_MODE_LABELS: Record<NotificationMode, string> = {
  all: 'Todos los mensajes',
  mentions: 'Solo menciones',
  none: 'Nada',
};

/** The mode in effect for a channel, or for the server when no id is given. */
export function currentMode(
  snapshot: ServerUnreadSnapshot | undefined,
  channelId?: string,
): NotificationMode {
  const preferences = snapshot?.alertState?.preferences;
  return channelId
    ? effectiveNotificationMode(preferences, channelId)
    : (preferences?.server ?? 'all');
}
