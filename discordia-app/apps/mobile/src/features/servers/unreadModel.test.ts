import type { ServerUnreadSnapshot } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import { channelBadge, serverBadge } from './unreadModel';

function snapshot(overrides: Partial<ServerUnreadSnapshot> = {}): ServerUnreadSnapshot {
  return {
    serverId: 's1',
    hasUnread: true,
    unreadChannelIds: ['c1', 'c2'],
    alertState: {
      membershipId: 'm1',
      serverMuted: false,
      mutedChannelIds: ['c2'],
      channelSequences: {},
    },
    mentionState: { membershipId: 'm1', channelSequences: { c2: '7' } },
    ...overrides,
  };
}

describe('unread badges', () => {
  it('marks unread channels and keeps mentions on muted ones', () => {
    expect(channelBadge(snapshot(), 'c1')).toEqual({
      unread: true,
      mentioned: false,
      muted: false,
    });
    expect(channelBadge(snapshot(), 'c2')).toEqual({
      unread: false,
      mentioned: true,
      muted: true,
    });
    expect(channelBadge(undefined, 'c1')).toEqual({
      unread: false,
      mentioned: false,
      muted: false,
    });
  });

  it('summarises a server from its unmuted channels and mentions', () => {
    expect(serverBadge(snapshot())).toEqual({ unread: true, mentions: 1 });
    expect(serverBadge(snapshot({ unreadChannelIds: ['c2'] })).unread).toBe(false);
    expect(serverBadge(undefined)).toEqual({ unread: false, mentions: 0 });
  });

  it('treats a muted server as quiet', () => {
    const muted = snapshot({
      alertState: {
        membershipId: 'm1',
        serverMuted: true,
        mutedChannelIds: [],
        channelSequences: {},
      },
    });
    expect(serverBadge(muted).unread).toBe(false);
    expect(channelBadge(muted, 'c1').muted).toBe(true);
  });
});
