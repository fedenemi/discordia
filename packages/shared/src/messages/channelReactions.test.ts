import { describe, expect, it } from 'vitest';
import {
  COMMON_REACTION_EMOJIS,
  channelReactionOptions,
  mergeReactionHistory,
  mergeReactionUpdate,
  reactionSummary,
  type ChannelReactionUpdate,
} from './channelReactions';
import {
  parseReactionEmoji,
  parseReactionHistory,
  parseReactionUpdate,
} from './channelReactionWire';
import { parseChannelMessage } from './channelMessageWire';
import type { ChannelMessage } from './channelMessages';

const emoji = { kind: 'unicode', value: '👍' } as const;
const message: ChannelMessage = {
  id: 'message',
  serverId: 'server',
  channelId: 'channel',
  authorId: 'me',
  clientMessageId: 'client',
  sequence: 3,
  content: 'Hello',
  createdAt: '2026-11-02T00:00:00Z',
  own: true,
};
const update: ChannelReactionUpdate = {
  serverId: 'server',
  channelId: 'channel',
  messageId: 'message',
  sequence: 3,
  emoji,
  count: 1,
  userId: 'me',
  reactedByUser: true,
  own: true,
  reactionsRevision: 1,
};
const summary = (
  revision: number,
  reactions = [{ emoji, count: 1, reactedByMe: true }],
) => ({
  ...message,
  reactionsRevision: revision,
  reactions,
});

describe('shared reaction clocks and choices', () => {
  it('offers twelve unique choices plus every existing provider identity', () => {
    expect(COMMON_REACTION_EMOJIS).toHaveLength(12);
    const unusual = { kind: 'unicode', value: '👩🏽‍🚀' } as const;
    const options = channelReactionOptions([
      { emoji, count: 1, reactedByMe: true },
      { emoji: unusual, count: 2, reactedByMe: false },
    ]);
    expect(options).toHaveLength(13);
    expect(options.at(-1)).toEqual(unusual);
  });
  it('separates own presence from a later actor count and ignores duplicates/older events', () => {
    let state = mergeReactionUpdate(undefined, {
      ...update,
      own: false,
      userId: 'other',
      count: 2,
      reactionsRevision: 2,
    });
    state = mergeReactionUpdate(state, update);
    expect(reactionSummary(state)).toEqual([
      { emoji, count: 2, reactedByMe: true },
    ]);
    state = mergeReactionUpdate(state, {
      ...update,
      count: 0,
      reactedByUser: false,
      reactionsRevision: 3,
    });
    state = mergeReactionUpdate(state, update);
    expect(reactionSummary(state)).toEqual([]);
    expect(mergeReactionUpdate(state, { ...update, sequence: 4 })).toBe(state);
  });
  it('history establishes absent emoji clocks and preserves later actor-specific observations', () => {
    let state = mergeReactionUpdate(undefined, {
      ...update,
      count: 3,
      reactionsRevision: 8,
      own: false,
    });
    state = mergeReactionHistory(state, summary(6))!;
    expect(reactionSummary(state)).toEqual([
      { emoji, count: 3, reactedByMe: true },
    ]);
    state = mergeReactionHistory(state, summary(7, []))!;
    expect(reactionSummary(state)).toEqual([
      { emoji, count: 3, reactedByMe: false },
    ]);
    state = mergeReactionUpdate(state, { ...update, reactionsRevision: 6 });
    expect(reactionSummary(state)[0].reactedByMe).toBe(false);
    const absentEmoji = {
      ...update,
      emoji: { kind: 'unicode', value: '🔥' } as const,
      reactionsRevision: 7,
    };
    state = mergeReactionUpdate(state, absentEmoji);
    expect(reactionSummary(state)).toHaveLength(1);
    expect(mergeReactionHistory(state, message)).toBe(state);
    expect(mergeReactionHistory(state, summary(5))).toBe(state);
  });
  it('preserves newer own presence while applying newer counts from history', () => {
    const state = mergeReactionHistory(
      mergeReactionUpdate(undefined, { ...update, reactionsRevision: 9 }),
      summary(8, []),
    )!;
    expect(reactionSummary(state)).toEqual([
      { emoji, count: 1, reactedByMe: true },
    ]);
    expect(
      reactionSummary(mergeReactionHistory(state, summary(10, []))!),
    ).toEqual([]);
  });
});

describe('runtime reaction contract', () => {
  it.each(['👍', '❤️', '👩🏽‍🚀', '🇦🇷', '1️⃣', '🏴\u{e0067}\u{e0062}\u{e007f}'])(
    'preserves Unicode identity %s',
    (value) => {
      expect(parseReactionEmoji({ kind: 'unicode', value })).toEqual({
        kind: 'unicode',
        value,
      });
    },
  );
  it.each(['', 'text', '👍text', '👍🔥', '🏽', '🇦', '1', '👍\0', '👍 '])(
    'rejects malformed emoji %s',
    (value) => {
      expect(parseReactionEmoji({ kind: 'unicode', value })).toBeUndefined();
    },
  );
  it('validates paired history fields and positive, unique summaries', () => {
    expect(parseReactionHistory({})).toEqual({});
    expect(
      parseReactionHistory({ reactions: [], reactions_revision: 0 }),
    ).toEqual({ reactions: [], reactionsRevision: 0 });
    const reaction = { emoji, count: 1, reacted_by_me: true };
    for (const item of [
      { reactions: [] },
      { reactions_revision: -1 },
      { reactions: [], reactions_revision: -1 },
      { reactions: [reaction], reactions_revision: 0 },
      { reactions: [reaction, reaction], reactions_revision: 1 },
      ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'].map((count) => ({
        reactions: [{ ...reaction, count }],
        reactions_revision: 1,
      })),
      { reactions: [{ ...reaction, reacted_by_me: 1 }], reactions_revision: 1 },
    ])
      expect(parseReactionHistory(item)).toBeUndefined();
    const wire = {
      id: 'm',
      server_id: 's',
      channel_id: 'c',
      author_id: 'u',
      client_message_id: 'client',
      sequence: 1,
      content: 'Hi',
      created_at: message.createdAt,
    };
    expect(
      parseChannelMessage(
        { ...wire, reactions: [] },
        { serverId: 's', channelId: 'c', userId: 'u' },
      ),
    ).toBeUndefined();
  });
  it('validates event identity, absolute counts, actor presence and independent revisions', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const context = { serverId: 's', channelId: 'c', userId: id };
    const wire = {
      channel_id: 'c',
      message_id: id,
      user_id: id,
      sequence: 1,
      emoji,
      count: 1,
      reacted_by_user: true,
      reactions_revision: 2,
    };
    expect(parseReactionUpdate(wire, context)).toMatchObject({
      own: true,
      count: 1,
      reactionsRevision: 2,
    });
    for (const change of [
      { channel_id: 'wrong' },
      { message_id: '' },
      { user_id: null },
      { sequence: 0 },
      { count: -1 },
      { count: 0 },
      { count: 1.5 },
      { reacted_by_user: 'yes' },
      { reactions_revision: 0 },
      { reactions_revision: -1 },
      { emoji: { kind: 'custom', value: '👍' } },
    ])
      expect(
        parseReactionUpdate({ ...wire, ...change }, context),
      ).toBeUndefined();
    expect(
      parseReactionUpdate(
        { ...wire, count: 0, reacted_by_user: false },
        context,
      ),
    ).toMatchObject({ count: 0 });
  });
});
