import {
  parseInvitationToken,
  type NavigationOrderMove,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';

export type ChannelGroup = Readonly<{
  /** `null` is the server's uncategorised "General" group. */
  id: string | null;
  name: string;
  channels: readonly ServerChannel[];
}>;

function byPosition<T extends { position: number; name: string }>(a: T, b: T) {
  return a.position - b.position || a.name.localeCompare(b.name, 'es');
}

/**
 * Arrange navigation the way Servers defines it: the uncategorised "General"
 * group first, then categories by position, each with its channels by position.
 * A channel pointing at a category this member cannot see falls back to General
 * rather than disappearing. General is listed even when empty so a new server
 * still offers a place to create its first channel; empty categories stay too.
 */
export function groupChannels(
  detail: Pick<ServerDetail, 'categories' | 'channels'>,
): ChannelGroup[] {
  const known = new Set(detail.categories.map(category => category.id));
  const inGroup = (id: string | null) =>
    detail.channels
      .filter(channel =>
        id === null
          ? !channel.categoryId || !known.has(channel.categoryId)
          : channel.categoryId === id,
      )
      .sort(byPosition);
  return [
    { id: null, name: 'General', channels: inGroup(null) },
    ...[...detail.categories]
      .sort(byPosition)
      .map(category => ({ ...category, channels: inGroup(category.id) })),
  ];
}

/**
 * The ordering command that moves a channel one step inside its own group, or
 * `undefined` at either end. Positions are the dense zero-based index among the
 * group's channels, which is the contract of the Servers ordering endpoint.
 */
export function channelStep(
  detail: Pick<ServerDetail, 'categories' | 'channels'>,
  channelId: string,
  direction: 'up' | 'down',
): NavigationOrderMove | undefined {
  const group = groupChannels(detail).find(candidate =>
    candidate.channels.some(channel => channel.id === channelId),
  );
  if (!group) return undefined;
  const index = group.channels.findIndex(channel => channel.id === channelId);
  const position = direction === 'up' ? index - 1 : index + 1;
  if (position < 0 || position >= group.channels.length) return undefined;
  return {
    resourceType: 'channel',
    resourceId: channelId,
    categoryId: group.id,
    position,
  };
}

const BARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Accept what a person actually pastes: the full invitation link, just its
 * `#token=…` fragment, or the bare token. Anything else is rejected locally so
 * an obviously wrong paste never reaches the server.
 */
export function parseInvitationInput(text: string): string | undefined {
  const value = text.trim();
  if (BARE_TOKEN.test(value)) return value;
  return parseInvitationToken(value);
}
