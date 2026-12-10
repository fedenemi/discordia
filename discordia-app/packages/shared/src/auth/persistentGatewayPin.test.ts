import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
  setAuthenticatedUser,
} from './activeSession';
import { createPersistentGatewaySession } from './persistentGatewaySession';
import type { PinCredentialRecord } from './pin';

const userId = '00000000-0000-4000-8000-000000000001';
const otherUserId = '00000000-0000-4000-8000-000000000099';
const deviceCredential = 'A'.repeat(43);
const user = { email: 'pin@example.test', displayName: 'PIN user' };

function response(body: unknown, status: number): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sessionResponse(identityUserId = userId) {
  return {
    access_token: 'pin-access-token',
    refresh_token: 'pin-refresh-token',
    token_type: 'Bearer',
    access_token_expires_at: '2026-10-21T18:15:00Z',
    session_expires_at: '2026-10-28T18:00:00Z',
    identity: {
      user_id: identityUserId,
      session_id: '00000000-0000-4000-8000-000000000002',
      is_staff: false,
    },
  };
}

function createSessionPersistence() {
  let value: Readonly<{ user: typeof user; refreshToken: string }> | undefined;
  return {
    clear: vi.fn(async () => {
      value = undefined;
    }),
    read: vi.fn(async () => value),
    write: vi.fn(async (next) => {
      value = next;
    }),
    current: () => value,
  };
}

function createPinPersistence(initial?: PinCredentialRecord) {
  let value = initial;
  return {
    clear: vi.fn(async () => {
      value = undefined;
    }),
    read: vi.fn(async () => value),
    write: vi.fn(async (next) => {
      value = next;
    }),
    current: () => value,
  };
}

function activeSession() {
  return {
    accessToken: 'current-access-token',
    refreshToken: 'current-refresh-token',
    tokenType: 'Bearer' as const,
    accessTokenExpiresAt: '2026-10-21T18:15:00Z',
    sessionExpiresAt: '2026-10-28T18:00:00Z',
    identity: {
      userId,
      sessionId: '00000000-0000-4000-8000-000000000003',
      isStaff: false,
    },
  };
}

afterEach(clearActiveSession);

describe('persistent Gateway PIN lifecycle', () => {
  it('stores only the returned opaque credential and local account reference', async () => {
    setActiveSession(activeSession());
    setAuthenticatedUser(user);
    const pinPersistence = createPinPersistence();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      response(
        {
          device_credential: deviceCredential,
          created_at: '2026-10-21T18:00:00Z',
        },
        201,
      ),
    );
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence: createSessionPersistence(),
      pinPersistence,
    });

    await expect(session.enrollPin('123456')).resolves.toEqual({
      userId,
      user,
    });
    expect(pinPersistence.current()).toEqual({
      account: { userId, user },
      deviceCredential,
    });
    expect(JSON.stringify(pinPersistence.current())).not.toContain('123456');
  });

  it('reads the secure credential inside the queue and activates the returned session', async () => {
    const storedPin = { account: { userId, user }, deviceCredential };
    const pinPersistence = createPinPersistence(storedPin);
    const sessionPersistence = createSessionPersistence();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(sessionResponse(), 201));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence: sessionPersistence,
      pinPersistence,
    });

    await expect(session.readPinAccount()).resolves.toEqual(storedPin.account);
    await expect(session.loginWithPin('123456')).resolves.toEqual(user);
    expect(sessionPersistence.current()).toEqual({
      user,
      refreshToken: 'pin-refresh-token',
    });
    expect(getActiveSession()?.identity.userId).toBe(userId);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ device_credential: deviceCredential, pin: '123456' }),
    );
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).not.toContain(
      user.email,
    );
  });

  it('does not erase a binding after neutral invalid credentials', async () => {
    const storedPin = { account: { userId, user }, deviceCredential };
    const pinPersistence = createPinPersistence(storedPin);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(response({ code: 'invalid_pin_credentials' }, 401)),
      persistence: createSessionPersistence(),
      pinPersistence,
    });

    await expect(session.loginWithPin('000000')).rejects.toMatchObject({
      code: 'invalid_pin_credentials',
    });
    expect(pinPersistence.current()).toEqual(storedPin);
    expect(pinPersistence.clear).not.toHaveBeenCalled();
  });

  it('falls back without a request when secure storage has no binding', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence: createSessionPersistence(),
      pinPersistence: createPinPersistence(),
    });

    await expect(session.loginWithPin('123456')).rejects.toMatchObject({
      code: 'credential_unavailable',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a mismatched authoritative identity, revokes it and clears the binding', async () => {
    const pinPersistence = createPinPersistence({
      account: { userId, user },
      deviceCredential,
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(sessionResponse(otherUserId), 201))
      .mockResolvedValueOnce(response({}, 204));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence: createSessionPersistence(),
      pinPersistence,
    });

    await expect(session.loginWithPin('123456')).rejects.toMatchObject({
      code: 'unexpected_response',
    });
    expect(pinPersistence.current()).toBeUndefined();
    expect(getActiveSession()).toBeUndefined();
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://gateway.example.test/api/v1/users/sessions/current',
    );
  });

  it('retires another account binding only after a successful full login', async () => {
    const pinPersistence = createPinPersistence({
      account: { userId, user },
      deviceCredential,
    });
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(response(sessionResponse(otherUserId), 201)),
      persistence: createSessionPersistence(),
      pinPersistence,
    });

    await session.login({
      email: 'other@example.test',
      password: 'full-password',
    });

    expect(pinPersistence.current()).toBeUndefined();
    expect(pinPersistence.clear).toHaveBeenCalledOnce();
  });

  it('retires another account binding after an accepted Google session', async () => {
    const pinPersistence = createPinPersistence({
      account: { userId, user },
      deviceCredential,
    });
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      persistence: createSessionPersistence(),
      pinPersistence,
    });
    const googleUser = {
      email: 'other@example.test',
      displayName: 'Other user',
    };

    await session.acceptSession(
      {
        ...activeSession(),
        identity: { ...activeSession().identity, userId: otherUserId },
      },
      googleUser,
      new AbortController().signal,
    );

    expect(pinPersistence.current()).toBeUndefined();
    expect(pinPersistence.clear).toHaveBeenCalledOnce();
  });
});
