import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from './activeSession';
import { createGatewayPinClient } from './gatewayPinClient';

const deviceCredential = 'A'.repeat(43);
const retryAt = '2026-10-21T18:30:00Z';
const sessionResponse = {
  access_token: 'pin-access-token',
  refresh_token: 'pin-refresh-token',
  token_type: 'Bearer',
  access_token_expires_at: '2026-10-21T18:15:00Z',
  session_expires_at: '2026-10-28T18:00:00Z',
  identity: {
    user_id: '00000000-0000-4000-8000-000000000001',
    session_id: '00000000-0000-4000-8000-000000000002',
    is_staff: false,
  },
};

function response(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  setActiveSession({
    accessToken: 'current-access-token',
    refreshToken: 'current-refresh-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-10-21T18:15:00Z',
    sessionExpiresAt: '2026-10-28T18:00:00Z',
    identity: {
      userId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000003',
      isStaff: false,
    },
  });
});

afterEach(clearActiveSession);

describe('Gateway PIN client', () => {
  it('enrolls through the protected route and validates the returned credential', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      response(
        {
          device_credential: deviceCredential,
          created_at: '2026-10-21T18:00:00Z',
        },
        201,
      ),
    );
    const client = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test/',
      fetch: fetchMock,
    });

    await expect(client.enroll('123456')).resolves.toEqual({
      deviceCredential,
      createdAt: '2026-10-21T18:00:00Z',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/me/pin-credentials',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer current-access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pin: '123456' }),
      },
    );
  });

  it('does not attempt enrollment without the in-memory access token', async () => {
    clearActiveSession();
    const fetchMock = vi.fn<typeof fetch>();
    const client = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
    });

    await expect(client.enroll('123456')).rejects.toMatchObject({
      code: 'enrollment_unavailable',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a body-token session without sending email or access-token identity', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(sessionResponse, 201));
    const client = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
    });

    await expect(
      client.createSession(deviceCredential, '123456'),
    ).resolves.toEqual({
      accessToken: 'pin-access-token',
      refreshToken: 'pin-refresh-token',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-10-21T18:15:00Z',
      sessionExpiresAt: '2026-10-28T18:00:00Z',
      identity: {
        userId: '00000000-0000-4000-8000-000000000001',
        sessionId: '00000000-0000-4000-8000-000000000002',
        isStaff: false,
      },
    });
    const [, request] = fetchMock.mock.calls[0];
    expect(request?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    expect(request?.body).toBe(
      JSON.stringify({ device_credential: deviceCredential, pin: '123456' }),
    );
    expect(String(request?.body)).not.toContain('email');
  });

  it.each([
    [401, { code: 'invalid_pin_credentials' }, 'invalid_pin_credentials'],
    [422, { code: 'invalid_request' }, 'invalid_request'],
    [429, { message: 'limited' }, 'rate_limited'],
    [503, { message: 'unavailable' }, 'request_uncertain'],
  ] as const)('maps PIN login status %s to %s', async (status, body, code) => {
    const client = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(response(body, status)),
    });

    await expect(
      client.createSession(deviceCredential, '000000'),
    ).rejects.toMatchObject({
      code,
    });
  });

  it('preserves Users authoritative lock time', async () => {
    const client = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          response({ code: 'pin_temporarily_locked', retry_at: retryAt }, 423),
        ),
    });

    await expect(
      client.createSession(deviceCredential, '000000'),
    ).rejects.toMatchObject({
      code: 'pin_temporarily_locked',
      retryAt,
    });
  });

  it('treats malformed successes and transport failures safely', async () => {
    const malformed = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          response({ ...sessionResponse, refresh_token: undefined }, 201),
        ),
    });
    const offline = createGatewayPinClient({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')),
    });

    await expect(
      malformed.createSession(deviceCredential, '123456'),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
    await expect(
      offline.createSession(deviceCredential, '123456'),
    ).rejects.toMatchObject({ code: 'request_uncertain' });
  });
});
