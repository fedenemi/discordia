import { describe, expect, it } from 'vitest';
import {
  hasNewNotificationActivity,
  parseNotificationAlertState,
} from './notificationMutes';
import type { NotificationAlertState, ServerUnreadSnapshot } from './unread';
const server = '10000000-0000-4000-8000-000000000001';
const channel = '11000000-0000-4000-8000-000000000001';
const member = '12000000-0000-4000-8000-000000000001';
function snapshot(
  seq: string,
  changes: Partial<NotificationAlertState> = {},
): ServerUnreadSnapshot {
  return {
    serverId: server,
    hasUnread: true,
    unreadChannelIds: [channel],
    alertState: {
      membershipId: member,
      serverMuted: false,
      mutedChannelIds: [],
      channelSequences: { [channel]: seq },
      ...changes,
    },
  };
}
describe('notification muting and activity', () => {
  it('detects new activity while a channel was already unread, but never on baseline or read-only updates', () => {
    expect(hasNewNotificationActivity(undefined, snapshot('7'))).toBe(false);
    expect(hasNewNotificationActivity(snapshot('7'), snapshot('7'))).toBe(
      false,
    );
    expect(hasNewNotificationActivity(snapshot('7'), snapshot('6'))).toBe(
      false,
    );
    expect(hasNewNotificationActivity(snapshot('7'), snapshot('8'))).toBe(true);
    expect(hasNewNotificationActivity(snapshot('0'), snapshot('1'))).toBe(true);
    expect(
      hasNewNotificationActivity(snapshot('7'), {
        ...snapshot('8'),
        hasUnread: false,
        unreadChannelIds: [],
      }),
    ).toBe(false);
  });
  it('silences channels and servers without changing unread values and restores alerts after unmute', () => {
    const before = snapshot('7');
    expect(
      hasNewNotificationActivity(
        before,
        snapshot('8', { mutedChannelIds: [channel] }),
      ),
    ).toBe(false);
    expect(
      hasNewNotificationActivity(before, snapshot('8', { serverMuted: true })),
    ).toBe(false);
    expect(
      hasNewNotificationActivity(
        snapshot('8', { serverMuted: true }),
        snapshot('9'),
      ),
    ).toBe(false);
    expect(hasNewNotificationActivity(snapshot('9'), snapshot('10'))).toBe(
      true,
    );
    expect(before.unreadChannelIds).toEqual([channel]);
  });
  it('does not announce old activity after rejoin, new visibility, or an older API response', () => {
    expect(
      hasNewNotificationActivity(
        snapshot('7'),
        snapshot('8', { membershipId: server }),
      ),
    ).toBe(false);
    expect(
      hasNewNotificationActivity(
        snapshot('7', { channelSequences: {} }),
        snapshot('8'),
      ),
    ).toBe(false);
    expect(
      hasNewNotificationActivity(snapshot('7'), {
        serverId: server,
        hasUnread: true,
        unreadChannelIds: [channel],
      }),
    ).toBe(false);
  });
  it('validates IDs, strict booleans, duplicate channels, and signed-64-bit sequence strings', () => {
    const wire = {
      membership_id: member,
      server_muted: false,
      muted_channel_ids: [],
      channel_sequences: { [channel]: '9223372036854775807' },
    };
    expect(parseNotificationAlertState(wire)?.channelSequences[channel]).toBe(
      '9223372036854775807',
    );
    for (const invalid of [
      undefined,
      { ...wire, server_muted: 'false' },
      { ...wire, membership_id: 'other' },
      { ...wire, muted_channel_ids: [channel, channel] },
      { ...wire, channel_sequences: { [channel]: '9223372036854775808' } },
      { ...wire, channel_sequences: { [channel]: 7 } },
    ])
      expect(parseNotificationAlertState(invalid)).toBeUndefined();
  });
});
