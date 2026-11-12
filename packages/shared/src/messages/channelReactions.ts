import type { ChannelMessage } from './channelMessages';
import type { CustomEmoji } from '../servers/customEmojis';

export type UnicodeReaction = Readonly<{ kind: 'unicode'; value: string }>;
/** A server custom emoji. Commands send only `id`; results carry the immutable
 * name Communications captured, so deleted emojis still render as `:name:`.
 */
export type CustomReaction = Readonly<{
  kind: 'custom';
  id: string;
  name: string;
}>;
export type ReactionEmoji = UnicodeReaction | CustomReaction;
export type ChannelReaction = Readonly<{
  emoji: ReactionEmoji;
  count: number;
  reactedByMe: boolean;
}>;
export type ChannelReactionUpdate = Readonly<{
  serverId: string;
  channelId: string;
  messageId: string;
  sequence: number;
  emoji: ReactionEmoji;
  count: number;
  userId: string;
  reactedByUser: boolean;
  own: boolean;
  reactionsRevision: number;
}>;
export type SetChannelReaction = Readonly<{
  requestId: string;
  channelId: string;
  messageId: string;
  emoji: ReactionEmoji;
  reacted: boolean;
}>;

/** Stable identity: a Unicode spelling never starts with `custom:`. */
export function reactionKey(emoji: ReactionEmoji): string {
  return emoji.kind === 'unicode' ? emoji.value : `custom:${emoji.id}`;
}

/** Text used for accessible labels and as the image fallback. */
export function reactionLabel(emoji: ReactionEmoji): string {
  return emoji.kind === 'unicode' ? emoji.value : `:${emoji.name}:`;
}

export function customReaction(emoji: Pick<CustomEmoji, 'id' | 'name'>) {
  return { kind: 'custom', id: emoji.id, name: emoji.name } as const;
}

/** Small product palette, not a Unicode allowlist. Communications owns acceptance. */
export const COMMON_REACTION_EMOJIS: readonly UnicodeReaction[] = [
  '👍',
  '👎',
  '❤️',
  '😂',
  '😮',
  '😢',
  '😡',
  '🎉',
  '🔥',
  '👏',
  '🙏',
  '✅',
].map((value) => ({ kind: 'unicode', value }));

/** Existing identities stay selectable even when they are outside the common
 * palette or were deleted from the catalog (so own reactions can be removed).
 * Custom choices come from the current server catalog only.
 */
export function channelReactionOptions(
  reactions: readonly ChannelReaction[] = [],
  customEmojis: readonly CustomEmoji[] = [],
): readonly ReactionEmoji[] {
  const options = new Map<string, ReactionEmoji>(
    COMMON_REACTION_EMOJIS.map((emoji) => [emoji.value, emoji]),
  );
  for (const emoji of customEmojis) {
    const reaction = customReaction(emoji);
    options.set(reactionKey(reaction), reaction);
  }
  for (const reaction of reactions)
    options.set(reactionKey(reaction.emoji), reaction.emoji);
  return [...options.values()];
}

type Entry = Readonly<{
  emoji: ReactionEmoji;
  count: number;
  countRevision: number;
  reactedByMe: boolean;
  presenceRevision: number;
}>;
export type MessageReactionState = Readonly<{
  sequence: number;
  baseline: number;
  entries: ReadonlyMap<string, Entry>;
}>;

function empty(sequence: number): MessageReactionState {
  return { sequence, baseline: -1, entries: new Map() };
}
function absent(emoji: ReactionEmoji, revision: number): Entry {
  return {
    emoji,
    count: 0,
    countRevision: revision,
    reactedByMe: false,
    presenceRevision: revision,
  };
}

/**
 * Counts and own presence have independent clocks. A later event from another
 * actor updates the absolute count without suppressing a delayed own event.
 * Zero entries retain their clocks so duplicate removals cannot restore chips.
 */
export function mergeReactionUpdate(
  state: MessageReactionState | undefined,
  update: ChannelReactionUpdate,
): MessageReactionState {
  const current = state ?? empty(update.sequence);
  if (current.sequence !== update.sequence) return current;
  const key = reactionKey(update.emoji);
  const previous =
    current.entries.get(key) ?? absent(update.emoji, current.baseline);
  const revision = update.reactionsRevision;
  const entry = {
    emoji: update.emoji,
    count: revision > previous.countRevision ? update.count : previous.count,
    countRevision: Math.max(revision, previous.countRevision),
    reactedByMe:
      update.own && revision > previous.presenceRevision
        ? update.reactedByUser
        : previous.reactedByMe,
    presenceRevision: update.own
      ? Math.max(revision, previous.presenceRevision)
      : previous.presenceRevision,
  };
  return {
    ...current,
    entries: new Map(current.entries).set(key, entry),
  };
}

/**
 * A personalized history snapshot establishes absence as well as presence for
 * every emoji at its revision. Preserve newer count/presence clocks separately;
 * creation and content events without summaries never establish this baseline.
 */
export function mergeReactionHistory(
  state: MessageReactionState | undefined,
  message: ChannelMessage,
): MessageReactionState | undefined {
  if (
    message.reactions === undefined ||
    message.reactionsRevision === undefined
  )
    return state;
  const current = state ?? empty(message.sequence);
  const revision = message.reactionsRevision;
  if (current.sequence !== message.sequence || revision < current.baseline)
    return current;
  const summary = new Map(
    message.reactions.map((reaction) => [
      reactionKey(reaction.emoji),
      reaction,
    ]),
  );
  const entries = new Map(current.entries);
  for (const key of new Set([...entries.keys(), ...summary.keys()])) {
    const reaction = summary.get(key);
    const previous =
      entries.get(key) ?? absent(reaction!.emoji, current.baseline);
    entries.set(key, {
      emoji: reaction?.emoji ?? previous.emoji,
      count:
        revision >= previous.countRevision
          ? (reaction?.count ?? 0)
          : previous.count,
      countRevision: Math.max(revision, previous.countRevision),
      reactedByMe:
        revision >= previous.presenceRevision
          ? (reaction?.reactedByMe ?? false)
          : previous.reactedByMe,
      presenceRevision: Math.max(revision, previous.presenceRevision),
    });
  }
  return { ...current, baseline: revision, entries };
}

export function reactionSummary(
  state: MessageReactionState,
): readonly ChannelReaction[] {
  return [...state.entries]
    .filter(([, entry]) => entry.count > 0)
    .map(([, entry]) => ({
      emoji: entry.emoji,
      count: entry.count,
      reactedByMe: entry.reactedByMe,
    }));
}

export function reactionRevision(state: MessageReactionState): number {
  return Math.max(
    0,
    state.baseline,
    ...[...state.entries.values()].flatMap((entry) => [
      entry.countRevision,
      entry.presenceRevision,
    ]),
  );
}
