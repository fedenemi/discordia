import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearActiveSession,
  getActiveSession,
  getSessionState,
} from './activeSession';
import { createPersistentGatewaySession } from './persistentGatewaySession';

const user = { email: 'user@example.test', displayName: 'user' };
const stored = { user, refreshToken: 'stored-refresh' };

function sessionResponse(refreshToken = 'next-refresh') {
  return {
    access_token: 'access-token',
    refresh_token: refreshToken,
    token_type: 'Bearer',
    access_token_expires_at: '2026-09-18T12:00:00Z',
    session_expires_at: '2026-09-25T12:00:00Z',
    identity: { user_id: 'user-id', session_id: 'session-id', is_staff: false },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createPersistence(initial: typeof stored | null = stored) {
  let value: typeof stored | undefined = initial ?? undefined;
  return {
    clear: vi.fn(async () => {
      value = undefined;
    }),
    read: vi.fn(async () => value),
    write: vi.fn(async (next: typeof stored) => {
      value = next;
    }),
  };
}

afterEach(() => clearActiveSession());

describe('persistent Gateway session', () => {
  it('logs in with body delivery and persists the returned refresh token', async () => {
    const persistence = createPersistence(null);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse(), 201));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    await expect(
      session.login({ email: ' USER@example.test ', password: 'secret' }),
    ).resolves.toEqual(user);
    expect(persistence.write).toHaveBeenCalledWith({
      user,
      refreshToken: 'next-refresh',
    });
    expect(getActiveSession()?.accessToken).toBe('access-token');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions',
      expect.objectContaining({
        body: JSON.stringify({
          email: ' USER@example.test ',
          password: 'secret',
          refresh_token_delivery: 'body',
        }),
      }),
    );
  });

  it('registers with body delivery and persists the returned refresh token', async () => {
    const persistence = createPersistence(null);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse(), 201));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    await expect(
      session.register({
        username: ' New User ',
        email: ' NEW@example.test ',
        password: 'Password1',
      }),
    ).resolves.toEqual({
      displayName: 'New User',
      email: 'new@example.test',
    });
    expect(persistence.write).toHaveBeenCalledWith({
      user: {
        displayName: 'New User',
        email: 'new@example.test',
      },
      refreshToken: 'next-refresh',
    });
    expect(getActiveSession()?.accessToken).toBe('access-token');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users',
      expect.objectContaining({
        body: JSON.stringify({
          display_name: ' New User ',
          email: ' NEW@example.test ',
          password: 'Password1',
          refresh_token_delivery: 'body',
        }),
      }),
    );
  });

  it('restores presentation identity only after refreshing the saved session', async () => {
    const persistence = createPersistence();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse('rotated-refresh')));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    await expect(session.restore()).resolves.toEqual(user);
    expect(getSessionState()).toMatchObject({ user });
    expect(persistence.write).toHaveBeenCalledWith({
      user,
      refreshToken: 'rotated-refresh',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions/refresh',
      expect.objectContaining({
        body: JSON.stringify({ refresh_token: 'stored-refresh' }),
      }),
    );
  });

  it('clears a saved session when restoration fails', async () => {
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 401)),
      persistence,
    });

    await expect(session.restore()).resolves.toBeUndefined();
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(getSessionState()).toEqual({});
  });

  it('recovers from unreadable local session data', async () => {
    const persistence = createPersistence();
    persistence.read.mockRejectedValueOnce(new Error('storage unavailable'));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>(),
      persistence,
    });

    await expect(session.restore()).resolves.toBeUndefined();
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(getSessionState()).toEqual({});
  });

  it('rotates the persisted refresh token before access-token expiry', async () => {
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse(sessionResponse('rotated-refresh'))),
      persistence,
    });

    await session.refresh();

    expect(persistence.write).toHaveBeenCalledWith({
      user,
      refreshToken: 'rotated-refresh',
    });
    expect(getActiveSession()?.refreshToken).toBe('rotated-refresh');
  });

  it('revokes the Gateway session before clearing local state', async () => {
    const persistence = createPersistence();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 204,
      }),
    );
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    await session.logout();

    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/sessions/current',
      expect.objectContaining({
        body: JSON.stringify({ refresh_token: 'stored-refresh' }),
      }),
    );
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(getSessionState()).toEqual({});
  });

  it('keeps the local session when remote revocation fails', async () => {
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')),
      persistence,
    });

    await expect(session.logout()).rejects.toMatchObject({
      code: 'network_error',
    });
    expect(persistence.clear).not.toHaveBeenCalled();
  });
});
