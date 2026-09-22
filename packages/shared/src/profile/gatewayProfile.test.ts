import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewayProfileReader,
  GatewayProfileError,
} from './gatewayProfile';

const user = { email: 'alex@example.test', displayName: 'Alex' };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  clearActiveSession();
  setActiveSession({
    accessToken: 'access-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-09-17T23:00:00Z',
    sessionExpiresAt: '2026-09-24T23:00:00Z',
    identity: {
      userId: 'user-id',
      sessionId: 'session-id',
      isStaff: false,
    },
  });
});

afterEach(() => {
  clearActiveSession();
});

describe('Gateway own-profile reader', () => {
  it('uses the active bearer through the Gateway and maps the Users contract', async () => {
    const fetchImplementation = vi.fn().mockResolvedValue(
      response({
        name: 'Alex Discordia',
        avatar: 'https://cdn.example.test/alex.png',
        description: 'Una comunidad para compartir.',
        registered_at: '2026-09-01T12:00:00Z',
      }),
    );
    const readProfile = createGatewayProfileReader(
      'https://gateway.example.test/',
      { fetch: fetchImplementation },
    );

    await expect(readProfile(user)).resolves.toEqual({
      displayName: 'Alex Discordia',
      avatarUrl: 'https://cdn.example.test/alex.png',
      description: 'Una comunidad para compartir.',
      registeredAt: '2026-09-01T12:00:00Z',
    });
    expect(fetchImplementation).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/me/profile',
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
        },
      },
    );
  });

  it('does not call the Gateway without an active session', async () => {
    clearActiveSession();
    const fetchImplementation = vi.fn();
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: fetchImplementation,
    });

    await expect(readProfile(user)).rejects.toMatchObject({
      code: 'missing_session',
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it.each([
    ['an unauthorized response', response({}, 401), 'unauthorized'],
    ['a backend failure', response({}, 500), 'unexpected_response'],
    [
      'a malformed success response',
      response({ name: 'Alex' }),
      'unexpected_response',
    ],
  ])('rejects %s safely', async (_name, gatewayResponse, code) => {
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: vi.fn().mockResolvedValue(gatewayResponse),
    });

    await expect(readProfile(user)).rejects.toMatchObject({ code });
  });

  it('normalizes network failures', async () => {
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: vi.fn().mockRejectedValue(new Error('private network detail')),
    });

    await expect(readProfile(user)).rejects.toEqual(
      new GatewayProfileError(
        'network_error',
        'No pudimos comunicarnos con el servidor.',
      ),
    );
  });
});
