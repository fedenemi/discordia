import { describe, expect, it } from 'vitest';
import {
  effectiveNotificationMode,
  parseNotificationPreferences,
} from './notificationPreferences';
import {
  hasNewNotificationActivity,
  parseNotificationAlertState,
} from './notificationMutes';
import { hasNewNotificationMention } from './notificationMentions';
import type { NotificationAlertState, ServerUnreadSnapshot } from './unread';
const id = '11000000-0000-4000-8000-000000000001';
const member = '12000000-0000-4000-8000-000000000001';
function snapshot(
  seq: string,
  preferences: NotificationAlertState['preferences'],
  muted = false,
): ServerUnreadSnapshot {
  return {
    serverId: id,
    hasUnread: true,
    unreadChannelIds: [id],
    alertState: {
      membershipId: member,
      serverMuted: muted,
      mutedChannelIds: [],
      channelSequences: { [id]: seq },
      preferences,
    },
    mentionState: { membershipId: member, channelSequences: { [id]: seq } },
  };
}
describe('notification preferences', () => {
  it('channel overrides server in both directions and omission inherits', () => {
    for (const server of ['all', 'mentions', 'none'] as const) {
      expect(effectiveNotificationMode({ server, channels: {} }, id)).toBe(
        server,
      );
      for (const channel of ['all', 'mentions', 'none'] as const)
        expect(
          effectiveNotificationMode(
            { server, channels: { [id]: channel } },
            id,
          ),
        ).toBe(channel);
    }
    expect(effectiveNotificationMode(undefined, id)).toBe('all');
  });
  it('filters each alert kind and retains unread indicators; hard mute remains dominant', () => {
    for (const mode of ['all', 'mentions', 'none'] as const) {
      const p = { server: mode, channels: {} };
      const before = snapshot('7', p),
        after = snapshot('8', p);
      expect(hasNewNotificationActivity(before, after)).toBe(mode === 'all');
      expect(hasNewNotificationMention(before, after)).toBe(mode !== 'none');
      expect(hasNewNotificationActivity(before, snapshot('8', p, true))).toBe(
        false,
      );
      expect(hasNewNotificationMention(before, snapshot('8', p, true))).toBe(
        false,
      );
      expect(after.unreadChannelIds).toEqual([id]);
      expect(after.mentionState?.channelSequences[id]).toBe('8');
    }
  });
  it('does not replay activity when changing policy or receiving capability for the first time', () => {
    for (const mode of ['all', 'mentions', 'none'] as const) {
      for (const other of ['all', 'mentions', 'none'] as const) {
        if (mode === other) continue;
        const before = snapshot('7', { server: mode, channels: {} }),
          after = snapshot('8', { server: other, channels: {} });
        expect(hasNewNotificationActivity(before, after)).toBe(false);
        expect(hasNewNotificationMention(before, after)).toBe(false);
      }
    }
    expect(
      hasNewNotificationActivity(
        snapshot('7', undefined),
        snapshot('8', { server: 'all', channels: {} }),
      ),
    ).toBe(false);
  });
  it('validates additive capability strictly and supports an old response', () => {
    expect(parseNotificationPreferences({})).toBeUndefined();
    expect(
      parseNotificationPreferences({
        server_preference: 'mentions',
        channel_preferences: { [id]: 'all' },
      }),
    ).toEqual({ server: 'mentions', channels: { [id]: 'all' } });
    const base = {
      membership_id: member,
      server_muted: false,
      muted_channel_ids: [],
      channel_sequences: { [id]: '1' },
    };
    expect(parseNotificationAlertState(base)).toBeDefined();
    for (const fields of [
      { server_preference: 'bad', channel_preferences: {} },
      { server_preference: 'all', channel_preferences: { bad: 'none' } },
      { server_preference: 'all', channel_preferences: { [id]: null } },
      { server_preference: 'all' },
      { channel_preferences: {} },
    ]) {
      expect(() => parseNotificationPreferences(fields)).toThrow();
      expect(
        parseNotificationAlertState({ ...base, ...fields }),
      ).toBeUndefined();
    }
  });
});
