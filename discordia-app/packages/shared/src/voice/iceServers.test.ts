import { describe, expect, it } from 'vitest';

import { DEFAULT_ICE_SERVERS, parseIceServers } from './iceServers';

describe('parseIceServers', () => {
  it('falls back to public STUN without a usable value', () => {
    for (const raw of [undefined, '', '  ', 'not json', '{}', '[]']) {
      expect(parseIceServers(raw)).toBe(DEFAULT_ICE_SERVERS);
    }
  });

  it('accepts STUN and TURN entries with optional credentials', () => {
    const raw = JSON.stringify([
      { urls: 'stun:stun.example.org:3478' },
      {
        urls: ['turn:turn.example.org:3478', 'turns:turn.example.org:5349'],
        username: 'relay',
        credential: 'relay-only',
      },
    ]);
    expect(parseIceServers(raw)).toEqual(JSON.parse(raw));
  });

  it('rejects the whole list when one entry is malformed', () => {
    const bad = [
      [{ urls: 'https://example.org' }],
      [{ urls: [] }],
      [{ urls: 'turn:a', username: 1 }],
      [{ urls: 'turn:a', credential: {} }],
      [{ urls: 'stun:ok' }, null],
      [{ urls: 'stun:ok' }, { urls: ['turn:a', 3] }],
    ];
    for (const value of bad) {
      expect(parseIceServers(JSON.stringify(value))).toBe(DEFAULT_ICE_SERVERS);
    }
  });
});
