import { describe, expect, it } from 'vitest';

import { sessionRefreshDelay } from './sessionTiming';

describe('Mobile session timing', () => {
  it('renews the access token one minute before expiry', () => {
    const now = Date.parse('2026-09-17T20:00:00Z');

    expect(sessionRefreshDelay('2026-09-17T20:05:00Z', now)).toBe(240_000);
  });

  it.each(['invalid', '2026-09-17T20:00:30Z'])(
    'renews immediately for invalid or near expiry value %s',
    expiry => {
      const now = Date.parse('2026-09-17T20:00:00Z');
      expect(sessionRefreshDelay(expiry, now)).toBe(0);
    },
  );
});
