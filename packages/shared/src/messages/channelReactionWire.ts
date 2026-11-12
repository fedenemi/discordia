import {
  reactionKey,
  type ChannelReaction,
  type ChannelReactionUpdate,
  type ReactionEmoji,
} from './channelReactions';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nonnegative(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
export function reactionRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

/**
 * Check the Unicode transport shape without duplicating the provider's versioned
 * catalog. Preserve its canonical spelling, including ZWJ, tones and selectors.
 * This deliberately accepts future Unicode identities supplied by Communications.
 * Custom results must carry the canonical UUID and the Servers-supplied name;
 * whether the emoji still exists is irrelevant here (history stays readable).
 */
export function parseReactionEmoji(value: unknown): ReactionEmoji | undefined {
  if (record(value) && value.kind === 'custom') {
    if (
      !reactionRequestId(value.id) ||
      value.id !== value.id.toLowerCase() ||
      typeof value.name !== 'string' ||
      !/^[A-Za-z0-9_]{2,32}$/.test(value.name)
    )
      return;
    return { kind: 'custom', id: value.id, name: value.name };
  }
  if (
    !record(value) ||
    value.kind !== 'unicode' ||
    typeof value.value !== 'string' ||
    [...value.value].length > 64 ||
    !/^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u.test(
      value.value,
    )
  )
    return;
  return { kind: 'unicode', value: value.value };
}

/** Both fields are optional only together: absent creation state cannot erase history. */
export function parseReactionHistory(
  item: Record<string, unknown>,
):
  | { reactions?: readonly ChannelReaction[]; reactionsRevision?: number }
  | undefined {
  // Live acknowledgements carry the shared revision but no personalized summary.
  if (item.reactions === undefined) {
    if (
      item.reactions_revision === undefined ||
      nonnegative(item.reactions_revision)
    )
      return {};
    return;
  }
  if (!nonnegative(item.reactions_revision) || !Array.isArray(item.reactions))
    return;
  const reactions: ChannelReaction[] = [];
  const seen = new Set<string>();
  for (const raw of item.reactions) {
    if (!record(raw)) return;
    const emoji = parseReactionEmoji(raw.emoji);
    if (
      !emoji ||
      !nonnegative(raw.count) ||
      raw.count === 0 ||
      typeof raw.reacted_by_me !== 'boolean' ||
      seen.has(reactionKey(emoji))
    )
      return;
    seen.add(reactionKey(emoji));
    reactions.push({ emoji, count: raw.count, reactedByMe: raw.reacted_by_me });
  }
  if (item.reactions_revision === 0 && reactions.length) return;
  return { reactions, reactionsRevision: item.reactions_revision };
}

/** Validate absolute state at the shared socket boundary; actor identity is server supplied. */
export function parseReactionUpdate(
  value: unknown,
  context: {
    serverId: string;
    channelId: string;
    userId: string;
  },
): ChannelReactionUpdate | undefined {
  if (!record(value)) return;
  const emoji = parseReactionEmoji(value.emoji);
  if (
    !emoji ||
    value.channel_id !== context.channelId ||
    !reactionRequestId(value.message_id) ||
    !reactionRequestId(value.user_id) ||
    !nonnegative(value.sequence) ||
    value.sequence === 0 ||
    !nonnegative(value.reactions_revision) ||
    !nonnegative(value.count) ||
    typeof value.reacted_by_user !== 'boolean' ||
    (value.reacted_by_user && value.count === 0) ||
    (value.reacted_by_user && value.reactions_revision === 0)
  )
    return;
  return {
    serverId: context.serverId,
    channelId: context.channelId,
    messageId: value.message_id,
    sequence: value.sequence,
    emoji,
    count: value.count,
    userId: value.user_id,
    reactedByUser: value.reacted_by_user,
    own: value.user_id === context.userId,
    reactionsRevision: value.reactions_revision,
  };
}
