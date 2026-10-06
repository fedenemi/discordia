import { describe, expect, it } from 'vitest';
import { parseChannelMessage } from './channelMessageWire';
import { mergeChannelMessage } from './channelMessages';

const context = {
  serverId: 'server-1',
  channelId: 'channel-1',
  userId: 'author-1',
};
const row = {
  id: 'message-1',
  server_id: context.serverId,
  channel_id: context.channelId,
  author_id: context.userId,
  client_message_id: 'client-1',
  sequence: 3,
  content: 'Original',
  created_at: '2026-09-25T00:00:00Z',
};
const edited = {
  ...row,
  revision: 2,
  edited_at: '2026-09-25T01:00:00Z',
  content: 'Corrected',
};

describe('Communications message mutations', () => {
  it('normalizes legacy state and preserves the highest revision and creation position', () => {
    const original = parseChannelMessage(row, context)!;
    expect(original).toMatchObject({
      revision: 0,
      editedAt: null,
      deletedAt: null,
      own: true,
    });
    const update = parseChannelMessage(edited, context)!;
    const current = mergeChannelMessage([original], update);
    expect(current).toEqual([update]);
    expect(mergeChannelMessage(current, original)).toBe(current);
    expect(mergeChannelMessage(current, update)).toBe(current);
    expect(current[0].sequence).toBe(3);
    expect(
      mergeChannelMessage(current, { ...update, sequence: 4, revision: 3 }),
    ).toBe(current);
  });
  it('keeps tombstones without accepting a later active state', () => {
    const update = parseChannelMessage(edited, context)!;
    const tombstone = parseChannelMessage(
      {
        ...edited,
        content: null,
        revision: 3,
        deleted_at: '2026-09-25T02:00:00Z',
      },
      context,
    )!;
    const current = mergeChannelMessage([update], tombstone);
    expect(current[0].content).toBeNull();
    expect(mergeChannelMessage(current, { ...update, revision: 4 })).toBe(
      current,
    );
  });
  it('merges live edits after MongoDB truncates creation time to milliseconds', () => {
    const original = parseChannelMessage(
      { ...row, created_at: '2026-10-05T22:23:40.532207Z' },
      context,
    )!;
    const update = parseChannelMessage(
      { ...edited, created_at: '2026-10-05T22:23:40.532000Z' },
      context,
    )!;
    const current = mergeChannelMessage([original], update);
    expect(current[0]).toMatchObject({
      content: 'Corrected',
      revision: 2,
      sequence: original.sequence,
      createdAt: original.createdAt,
    });
    expect(mergeChannelMessage(current, update)).toBe(current);
    expect(
      mergeChannelMessage(current, {
        ...update,
        revision: 3,
        createdAt: '2026-10-05T22:23:40.533000Z',
      }),
    ).toBe(current);
  });
  it.each([
    { revision: null },
    { revision: -1 },
    { revision: 1 },
    { edited_at: '2026-09-25T01:00:00Z' },
    { revision: 1, edited_at: 'bad date' },
    { content: null },
    { deleted_at: '2026-09-25T01:00:00Z', revision: 1 },
    { channel_id: 'other' },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { content: ' ' },
    { content: '\0' },
    { content: 'a'.repeat(2001) },
  ])('rejects incompatible message state %j', (override) => {
    expect(
      parseChannelMessage({ ...row, ...override }, context),
    ).toBeUndefined();
  });
});
