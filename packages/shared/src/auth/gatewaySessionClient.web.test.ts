import { describe, expect, it, vi } from 'vitest';
import { createGatewaySessionClient } from './gatewaySessionClient';

const sessionResponse = {
  access_token: 'signed-access-token',
  token_type: 'Bearer',
  access_token_expires_at: '2026-09-12T15:15:00Z',
  session_expires_at: '2026-09-19T15:00:00Z',
  identity: {
    user_id: '00000000-0000-4000-8000-000000000001',
    session_id: '00000000-0000-4000-8000-000000000002',
    is_staff: false,
  },
};

function jsonResponse(body: unknown, status = 201): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createGatewaySessionClient', () => {
  it('requests browser-cookie delivery through the gateway', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse));
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test/',
      fetch: fetchMock,
    });

    await expect(
      client.createSession({ email: 'user@example.test', password: 'secret' }),
    ).resolves.toEqual({
      accessToken: 'signed-access-token',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-09-12T15:15:00Z',
      sessionExpiresAt: '2026-09-19T15:00:00Z',
      identity: {
        userId: '00000000-0000-4000-8000-000000000001',
        sessionId: '00000000-0000-4000-8000-000000000002',
        isStaff: false,
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions',
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: 'user@example.test',
          password: 'secret',
          refresh_token_delivery: 'cookie',
        }),
      },
    );
  });

  it.each([
    [401, 'invalid_credentials'],
    [422, 'invalid_request'],
    [500, 'unexpected_response'],
  ] as const)('maps status %s to %s', async (status, code) => {
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, status)),
    });

    const request = client.createSession({
      email: 'user@example.test',
      password: 'secret',
    });
    await expect(request).rejects.toMatchObject({ code });
  });

  it('rejects incomplete or cookie-leaking success responses', async () => {
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          jsonResponse({ ...sessionResponse, refresh_token: 'must-not-leak' }),
        ),
    });

    const request = client.createSession({
      email: 'user@example.test',
      password: 'secret',
    });
    await expect(request).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });

  it('distinguishes network failures', async () => {
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')),
    });

    const request = client.createSession({
      email: 'user@example.test',
      password: 'secret',
    });
    await expect(request).rejects.toMatchObject({
      code: 'network_error',
    });
  });

  it('revokes the browser session with its HttpOnly cookie', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test/',
      fetch: fetchMock,
    });

    await expect(client.revokeCurrentSession()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions/current',
      {
        method: 'DELETE',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      },
    );
  });

  it('rotates the browser session with its HttpOnly cookie', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse, 200));
    const client = createGatewaySessionClient({
      refreshTokenDelivery: 'cookie',
      apiBaseUrl: 'https://gateway.example.test/',
      fetch: fetchMock,
    });

    await expect(client.refreshSession()).resolves.toMatchObject({
      accessToken: 'signed-access-token',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions/refresh',
      {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      },
    );
  });
});
