import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayChannelMessagesAdapter } from './gatewayChannelMessagesAdapter';
import {
  channelReactionOptions,
  mergeReactionHistory,
  mergeReactionUpdate,
  reactionKey,
  reactionLabel,
  reactionSummary,
  type ChannelReactionUpdate,
  type CustomReaction,
} from './channelReactions';
import {
  parseReactionEmoji,
  parseReactionHistory,
} from './channelReactionWire';
import type {
  ChannelMessage,
  ChannelMessagesListener,
} from './channelMessages';

const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const party: CustomReaction = { kind: 'custom', id: id(7), name: 'party_cat' };

describe('custom reaction identity', () => {
  it('keys custom emojis by id and labels them by name', () => {
    expect(reactionKey(party)).toBe(`custom:${id(7)}`);
    expect(reactionKey({ kind: 'unicode', value: '👍' })).toBe('👍');
    expect(reactionLabel(party)).toBe(':party_cat:');
  });

  it('parses custom result emojis and rejects malformed ones', () => {
    expect(parseReactionEmoji(party)).toEqual(party);
    expect(parseReactionEmoji({ ...party, id: 'nope' })).toBeUndefined();
    expect(
      parseReactionEmoji({
        ...party,
        id: '7AAAAAAA-1111-4111-8111-111111111111',
      }),
    ).toBeUndefined();
    expect(parseReactionEmoji({ ...party, name: 'a' })).toBeUndefined();
    expect(parseReactionEmoji({ kind: 'custom', id: id(7) })).toBeUndefined();
  });

  it('accepts history mixing unicode and custom, rejecting duplicate ids', () => {
    const row = {
      reactions_revision: 3,
      reactions: [
        {
          emoji: { kind: 'unicode', value: '👍' },
          count: 1,
          reacted_by_me: false,
        },
        { emoji: party, count: 2, reacted_by_me: true },
      ],
    };
    expect(parseReactionHistory(row)?.reactions).toHaveLength(2);
    expect(
      parseReactionHistory({
        ...row,
        reactions: [row.reactions[1], row.reactions[1]],
      }),
    ).toBeUndefined();
  });

  it('offers catalog emojis and keeps existing deleted custom reactions', () => {
    const deleted: CustomReaction = { kind: 'custom', id: id(8), name: 'gone' };
    const options = channelReactionOptions(
      [{ emoji: deleted, count: 1, reactedByMe: true }],
      [
        {
          id: id(7),
          name: 'party_cat',
          imageUrl: 'https://cdn.test/a.png',
          createdAt: '2026-11-01T00:00:00Z',
        },
      ],
    );
    expect(options.map(reactionKey)).toEqual(
      expect.arrayContaining([`custom:${id(7)}`, `custom:${id(8)}`, '👍']),
    );
  });

  it('merges custom updates and history without colliding with unicode', () => {
    const message = {
      sequence: 4,
      reactionsRevision: 1,
      reactions: [{ emoji: party, count: 1, reactedByMe: false }],
    } as unknown as ChannelMessage;
    const history = mergeReactionHistory(undefined, message)!;
    const update: ChannelReactionUpdate = {
      serverId: id(4),
      channelId: id(2),
      messageId: id(3),
      sequence: 4,
      emoji: party,
      count: 2,
      userId: id(1),
      reactedByUser: true,
      own: true,
      reactionsRevision: 2,
    };
    expect(reactionSummary(mergeReactionUpdate(history, update))).toEqual([
      { emoji: party, count: 2, reactedByMe: true },
    ]);
  });
});

class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  close = vi.fn();
  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
}

describe('Gateway custom reaction commands', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Socket);
    setActiveSession({
      accessToken: 'test',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2099-01-01T00:00:00Z',
      sessionExpiresAt: '2099-01-02T00:00:00Z',
      identity: { userId: id(1), sessionId: id(6), isStaff: false },
    });
  });
  afterEach(() => {
    clearActiveSession();
    vi.unstubAllGlobals();
  });

  it('sends only the custom id and resolves with the named ACK', async () => {
    const socket = new Socket();
    const listener = {
      onStatus: vi.fn(),
      onError: vi.fn(),
      onMessage: vi.fn(),
      onReaction: vi.fn(),
    } satisfies ChannelMessagesListener;
    const opening = createGatewayChannelMessagesAdapter(
      'https://gateway.test',
      () => socket as unknown as WebSocket,
    ).connect({ serverId: id(4), channelId: id(2) }, listener);
    socket.emit({ type: 'connected' });
    socket.emit({ type: 'subscribed', channel_id: id(2) });
    const connection = await opening;
    const result = connection.setReaction!({
      requestId: id(5),
      channelId: id(2),
      messageId: id(3),
      emoji: party,
      reacted: true,
    });
    expect(socket.sent.at(-1)).toEqual({
      type: 'add_reaction',
      request_id: id(5),
      channel_id: id(2),
      message_id: id(3),
      emoji: { kind: 'custom', id: id(7) },
    });
    socket.emit({
      type: 'message_reaction_ack',
      request_id: id(5),
      channel_id: id(2),
      message_id: id(3),
      sequence: 4,
      emoji: party,
      count: 1,
      user_id: id(1),
      reacted_by_user: true,
      reactions_revision: 1,
    });
    await expect(result).resolves.toMatchObject({ emoji: party, own: true });
  });
});
