import { describe, expect, it } from 'vitest';
import { channelSendNotice } from './channelSendAccess';

// Local-time instants, so the expectations hold in any test time zone. The
// patterns accept both clocks es-AR locale data has used: "18:30" and
// "6:30 p. m.", the latter without a doubled full stop.
const now = new Date(2026, 11, 3, 15, 0, 0);
const laterToday = new Date(2026, 11, 3, 18, 30, 0).toISOString();
const nextWeek = new Date(2026, 11, 10, 9, 5, 0).toISOString();

describe('channelSendNotice', () => {
  it.each([undefined, true])(
    'lets the member write when the hint is %s',
    (canSendMessages) => {
      expect(channelSendNotice({}, { canSendMessages }, now)).toBe('');
    },
  );

  it('treats a mute deadline alone as no restriction', () => {
    // An older Servers build can send neither field; a newer one always pairs
    // an active mute with a refusal on the channel itself.
    expect(channelSendNotice({ muteExpiresAt: laterToday }, {}, now)).toBe('');
  });

  it('explains a channel the member can only read', () => {
    expect(channelSendNotice({}, { canSendMessages: false }, now)).toBe(
      'No podés escribir en este canal.',
    );
  });

  it('names the time a mute ends today', () => {
    expect(
      channelSendNotice(
        { muteExpiresAt: laterToday },
        { canSendMessages: false },
        now,
      ),
    ).toMatch(/^Estás silenciado hasta (18:30|6:30\sp\.\sm)\.$/);
  });

  it('adds the date when the mute ends on another day', () => {
    expect(
      channelSendNotice(
        { muteExpiresAt: nextWeek },
        { canSendMessages: false },
        now,
      ),
    ).toMatch(
      /^Estás silenciado hasta el 10\/12\/(20)?26,? (0?9:05|9:05\sa\.\sm)\.$/,
    );
  });
});
