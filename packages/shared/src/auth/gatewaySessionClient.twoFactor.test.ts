import { describe, expect, it, vi } from 'vitest';

import {
  createGatewaySessionClient,
  isGatewayTwoFactorChallenge,
} from './gatewaySessionClient';

const session = {
  access_token: 'access-token',
  token_type: 'Bearer',
  access_token_expires_at: '2026-10-22T21:00:00Z',
  session_expires_at: '2026-11-22T21:00:00Z',
  identity: {
    user_id: '00000000-0000-4000-8000-000000000331',
    session_id: '10000000-0000-4000-8000-000000000331',
    is_staff: false,
  },
};

describe('Gateway password and 2FA session contract', () => {
  it.each(['cookie', 'body'] as const)(
    'keeps the %s login pending until exact challenge completion',
    async (delivery) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              two_factor_required: true,
              challenge: 'opaque-first-factor-proof',
              expires_at: '2026-10-22T20:55:00Z',
            }),
            { status: 202 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              ...session,
              ...(delivery === 'body'
                ? { refresh_token: 'refresh-token' }
                : {}),
            }),
            { status: 201 },
          ),
        );
      const client = createGatewaySessionClient({
        apiBaseUrl: 'https://gateway.example.test',
        refreshTokenDelivery: delivery,
        fetch: request,
      });

      const first = await client.beginPasswordSession({
        email: 'person@example.test',
        password: 'correct-password',
      });
      expect(isGatewayTwoFactorChallenge(first)).toBe(true);
      if (!isGatewayTwoFactorChallenge(first))
        throw new Error('challenge expected');

      const completed = await client.completeTwoFactorSession(first.challenge, {
        method: 'totp',
        code: '123456',
      });
      expect(completed.accessToken).toBe('access-token');
      expect(completed.refreshToken).toBe(
        delivery === 'body' ? 'refresh-token' : undefined,
      );
      expect(request).toHaveBeenNthCalledWith(
        2,
        'https://gateway.example.test/api/v1/users/sessions/two-factor',
        expect.objectContaining({
          method: 'POST',
          ...(delivery === 'cookie' ? { credentials: 'include' } : {}),
          body: JSON.stringify({
            challenge: 'opaque-first-factor-proof',
            totp_code: '123456',
          }),
        }),
      );
      expect(request.mock.calls[1]?.[1]?.body).not.toContain(
        'person@example.test',
      );
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it('sends exactly one recovery factor and rejects replay authoritatively', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...session,
            refresh_token: 'refresh-token',
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'invalid_two_factor_challenge',
            message: 'expired',
          }),
          { status: 401 },
        ),
      );
    const client = createGatewaySessionClient({
      apiBaseUrl: 'https://gateway.example.test/',
      refreshTokenDelivery: 'body',
      fetch: request,
    });

    await client.completeTwoFactorSession('challenge', {
      method: 'recovery',
      code: ' ABCD-EFGH ',
    });
    expect(request.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ challenge: 'challenge', recovery_code: 'ABCD-EFGH' }),
    );
    await expect(
      client.completeTwoFactorSession('challenge', {
        method: 'recovery',
        code: 'ABCD-EFGH',
      }),
    ).rejects.toMatchObject({ code: 'invalid_two_factor_challenge' });
  });

  it.each([
    [401, 'invalid_two_factor_code', 'invalid_two_factor_code'],
    [429, 'two_factor_attempts_exceeded', 'two_factor_attempts_exceeded'],
    [503, 'two_factor_unavailable', 'two_factor_unavailable'],
  ] as const)('maps %s %s without retrying', async (status, code, expected) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ code, message: 'safe' }), { status }),
      );
    const client = createGatewaySessionClient({
      apiBaseUrl: 'https://gateway.example.test',
      refreshTokenDelivery: 'cookie',
      fetch: request,
    });
    await expect(
      client.completeTwoFactorSession('challenge', {
        method: 'totp',
        code: '000000',
      }),
    ).rejects.toMatchObject({ code: expected });
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects a challenge that also exposes session credentials', async () => {
    const client = createGatewaySessionClient({
      apiBaseUrl: 'https://gateway.example.test',
      refreshTokenDelivery: 'cookie',
      fetch: vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            two_factor_required: true,
            challenge: 'challenge',
            expires_at: '2026-10-22T20:55:00Z',
            access_token: 'must-not-exist',
          }),
          { status: 202 },
        ),
      ),
    });
    await expect(
      client.beginPasswordSession({
        email: 'person@example.test',
        password: 'password',
      }),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  });
});
