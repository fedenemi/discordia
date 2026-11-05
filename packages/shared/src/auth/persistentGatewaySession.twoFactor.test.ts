import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, getActiveSession } from './activeSession';
import { createPersistentGatewaySession } from './persistentGatewaySession';
import { isTwoFactorLoginChallenge } from './types';

afterEach(clearActiveSession);

describe('persistent Mobile two-factor login', () => {
  it('persists neither identity nor refresh token before final verification', async () => {
    const persistence = {
      clear: vi.fn().mockResolvedValue(undefined),
      read: vi.fn().mockResolvedValue(undefined),
      write: vi.fn().mockResolvedValue(undefined),
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            two_factor_required: true,
            challenge: 'opaque-challenge',
            expires_at: '2026-10-22T21:05:00Z',
          }),
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'access-token',
            refresh_token: 'refresh-token',
            token_type: 'Bearer',
            access_token_expires_at: '2026-10-22T21:30:00Z',
            session_expires_at: '2026-11-22T21:30:00Z',
            identity: {
              user_id: 'user-id',
              session_id: 'session-id',
              is_staff: false,
            },
          }),
          { status: 201 },
        ),
      );
    const owner = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: request,
      persistence,
    });

    const result = await owner.login({
      email: 'Person@Example.test',
      password: 'correct-password',
    });
    expect(isTwoFactorLoginChallenge(result)).toBe(true);
    expect(persistence.write).not.toHaveBeenCalled();
    expect(getActiveSession()).toBeUndefined();
    if (!isTwoFactorLoginChallenge(result))
      throw new Error('challenge expected');

    await expect(
      result.complete({ method: 'totp', code: '123456' }),
    ).resolves.toEqual({
      email: 'person@example.test',
      displayName: 'person',
    });
    expect(persistence.write).toHaveBeenCalledWith({
      user: { email: 'person@example.test', displayName: 'person' },
      refreshToken: 'refresh-token',
    });
    expect(getActiveSession()?.accessToken).toBe('access-token');
    expect(request).toHaveBeenCalledTimes(2);
  });
});
