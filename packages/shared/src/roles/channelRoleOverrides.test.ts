import { describe, expect, it } from 'vitest';
import {
  CHANNEL_OVERRIDE_PERMISSIONS,
  channelOverrideChoices,
  channelOverrideReplacement,
  inheritedChannelChoices,
  isChannelOverrideRevision,
} from './channelRoleOverrides';

describe('channel permission choices', () => {
  it('keeps inherit distinct from deny and resetting leaves no explicit entries', () => {
    const choices = inheritedChannelChoices();
    expect(Object.keys(choices)).toEqual([...CHANNEL_OVERRIDE_PERMISSIONS]);
    expect(channelOverrideReplacement(choices, '7')).toEqual({
      version: '7',
      allow: [],
      deny: [],
    });
    const value = channelOverrideChoices({
      allow: ['view_channels'],
      deny: ['send_messages'],
    });
    expect(value.view_channels).toBe('allow');
    expect(value.send_messages).toBe('deny');
    expect(value.speak).toBe('inherit');
    expect(channelOverrideReplacement(value, '9007199254740993')).toEqual({
      version: '9007199254740993',
      allow: ['view_channels'],
      deny: ['send_messages'],
    });
  });
  it.each(['1', '9007199254740993', '9223372036854775807'])(
    'keeps the signed-64-bit revision %s lossless',
    (value) => {
      expect(isChannelOverrideRevision(value)).toBe(true);
    },
  );
  it.each([1, null, '', '0', '01', '-1', '1.0', '9223372036854775808'])(
    'rejects noncanonical revision %j',
    (value) => {
      expect(isChannelOverrideRevision(value)).toBe(false);
    },
  );
});
