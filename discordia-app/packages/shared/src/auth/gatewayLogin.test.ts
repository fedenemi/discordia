import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGatewayLogin } from './gatewayLogin';
import { isTwoFactorLoginChallenge } from './types';
import {
  clearActiveSession,
  getActiveSession,
  getSessionState,
  setAuthenticatedUser,
} from './activeSession';

const response = {
  access_token: 'access',
  token_type: 'Bearer',
  access_token_expires_at: 'later',
  session_expires_at: 'later',
  identity: { user_id: 'user', session_id: 'session', is_staff: false },
};
afterEach(() => {
  vi.unstubAllGlobals();
  clearActiveSession();
});

describe('Gateway login and session lifecycle', () => {
  it.each(['cookie', 'body'] as const)(
    'stores a %s session and clears all identity on logout',
    async (delivery) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              ...response,
              ...(delivery === 'body' ? { refresh_token: 'refresh' } : {}),
            }),
            { status: 201 },
          ),
        ),
      );
      const user = await createGatewayLogin(
        'https://gateway.example.test',
        delivery,
      )({ email: ' USER@example.test ', password: 'secret' });
      expect(user).toEqual({ email: 'user@example.test', displayName: 'user' });
      if (isTwoFactorLoginChallenge(user)) throw new Error('session expected');
      expect(getActiveSession()?.accessToken).toBe('access');
      expect(getActiveSession()?.refreshToken).toBe(
        delivery === 'body' ? 'refresh' : undefined,
      );
      setAuthenticatedUser(user);
      clearActiveSession();
      expect(getActiveSession()).toBeUndefined();
      expect(getSessionState().user).toBeUndefined();
    },
  );
  it('maps Gateway failures to form errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 401 })),
    );
    await expect(
      createGatewayLogin(
        'https://gateway.example.test',
        'cookie',
      )({ email: 'user@example.test', password: 'wrong' }),
    ).rejects.toMatchObject({ code: 'login_failed' });
    expect(getActiveSession()).toBeUndefined();
  });
  it('tells a throttled user to wait instead of reporting a broken response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 429,
        }),
      ),
    );
    await expect(
      createGatewayLogin(
        'https://gateway.example.test',
        'cookie',
      )({ email: 'user@example.test', password: 'secret' }),
    ).rejects.toMatchObject({
      code: 'login_failed',
      message:
        'Hiciste demasiados intentos. Esperá un minuto y volvé a probar.',
    });
    expect(getActiveSession()).toBeUndefined();
  });
});
