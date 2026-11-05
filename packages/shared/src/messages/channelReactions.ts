import type { ChannelMessage } from './channelMessages';

export type UnicodeReaction = Readonly<{ kind: 'unicode'; value: string }>;
export type ChannelReaction = Readonly<{
  emoji: UnicodeReaction;
  count: number;
  reactedByMe: boolean;
}>;
export type ChannelReactionUpdate = Readonly<{
  serverId: string;
  channelId: string;
  messageId: string;
  sequence: number;
  emoji: UnicodeReaction;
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
  emoji: UnicodeReaction;
  reacted: boolean;
}>;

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

/** Existing identities stay selectable even when they are outside the common palette. */
export function channelReactionOptions(
  reactions: readonly ChannelReaction[] = [],
) {
  const options = new Map(
    COMMON_REACTION_EMOJIS.map((emoji) => [emoji.value, emoji]),
  );
  for (const reaction of reactions)
    options.set(reaction.emoji.value, reaction.emoji);
  return [...options.values()];
}

type Entry = Readonly<{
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
function absent(revision: number): Entry {
  return {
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
  const previous =
    current.entries.get(update.emoji.value) ?? absent(current.baseline);
  const revision = update.reactionsRevision;
  const entry = {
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
    entries: new Map(current.entries).set(update.emoji.value, entry),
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
    message.reactions.map((reaction) => [reaction.emoji.value, reaction]),
  );
  const entries = new Map(current.entries);
  for (const key of new Set([...entries.keys(), ...summary.keys()])) {
    const previous = entries.get(key) ?? absent(current.baseline);
    const reaction = summary.get(key);
    entries.set(key, {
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
    .map(([value, entry]) => ({
      emoji: { kind: 'unicode', value },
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
