import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearActiveSession,
  getActiveSession,
  getSessionState,
  setActiveSession,
  setAuthenticatedUser,
} from './activeSession';
import type { AuthenticatedSession } from './gatewaySessionClient';
import { createPersistentGatewaySession } from './persistentGatewaySession';
import type { OwnProfile } from '../profile/profile';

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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  // Let already admitted adapter work progress without releasing any I/O gate.
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

function activateStoredSession() {
  const active: AuthenticatedSession = {
    accessToken: 'initial-access',
    refreshToken: stored.refreshToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-09-18T12:00:00Z',
    sessionExpiresAt: '2026-09-25T12:00:00Z',
    identity: { userId: 'user-id', sessionId: 'session-id', isStaff: false },
  };
  setActiveSession(active);
  setAuthenticatedUser(user);
  return active;
}

function controlledRequests(count: number) {
  const responses = Array.from({ length: count }, () => deferred<Response>());
  let next = 0;
  const fetchMock = vi.fn<typeof fetch>(() => {
    const response = responses[next];
    next += 1;
    if (!response) throw new Error('Unexpected Gateway request');
    return response.promise;
  });
  return { fetchMock, responses };
}

function expectRequest(
  fetchMock: ReturnType<typeof controlledRequests>['fetchMock'],
  index: number,
  path: string,
  refreshToken: string,
) {
  expect(fetchMock).toHaveBeenNthCalledWith(
    index,
    `https://gateway.example.test/api/v1/users/sessions/${path}`,
    expect.objectContaining({
      body: JSON.stringify({ refresh_token: refreshToken }),
    }),
  );
}

afterEach(() => clearActiveSession());

describe('federated session adoption cancellation', () => {
  it('removes credentials written after cancellation and allows the next operation', async () => {
    const persistence = createPersistence(null);
    const writeFinished = deferred<void>();
    const originalWrite = persistence.write.getMockImplementation()!;
    persistence.write.mockImplementationOnce(async (record) => {
      await writeFinished.promise;
      await originalWrite(record);
    });
    const owner = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      persistence,
    });
    const controller = new AbortController();
    const credentials = activateStoredSession();
    clearActiveSession();
    const adoption = owner.acceptSession(credentials, user, controller.signal);
    const rejection = expect(adoption).rejects.toThrow('Login cancelled');
    await flushMicrotasks();
    controller.abort();
    writeFinished.resolve();
    await rejection;
    expect(getActiveSession()).toBeUndefined();
    expect(await persistence.read()).toBeUndefined();
    await expect(owner.restore()).resolves.toBeUndefined();
  });

  it('removes a late profile rewrite when cancellation happens during enrichment', async () => {
    const persistence = createPersistence(null);
    const profile = deferred<OwnProfile>();
    const reader = vi.fn(() => profile.promise);
    const owner = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      persistence,
      profileReader: reader,
    });
    const controller = new AbortController();
    const credentials = activateStoredSession();
    clearActiveSession();
    const adoption = owner.acceptSession(credentials, user, controller.signal);
    const rejection = expect(adoption).rejects.toThrow('Login cancelled');
    await flushMicrotasks();
    expect(reader).toHaveBeenCalledOnce();
    controller.abort();
    profile.resolve({
      displayName: 'Late name',
      avatarUrl: null,
      description: null,
      registeredAt: null,
    });
    await rejection;
    expect(persistence.write).toHaveBeenCalledTimes(2);
    expect(getActiveSession()).toBeUndefined();
    expect(await persistence.read()).toBeUndefined();
  });

  it('does not write credentials for a view that already retired', async () => {
    const persistence = createPersistence(null);
    const owner = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      persistence,
    });
    const controller = new AbortController();
    controller.abort();
    const credentials = activateStoredSession();
    clearActiveSession();
    await expect(
      owner.acceptSession(credentials, user, controller.signal),
    ).rejects.toThrow('Login cancelled');
    expect(persistence.write).not.toHaveBeenCalled();
    expect(getActiveSession()).toBeUndefined();
  });
});

describe('persistent Gateway session', () => {
  const profileReader = vi.fn().mockResolvedValue({
    displayName: 'Perfil real',
    avatarUrl: null,
    description: null,
    registeredAt: null,
  });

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

  it('uses the authoritative profile name after login and retains it for restoration', async () => {
    const persistence = createPersistence(null);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(sessionResponse(), 201));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
      profileReader,
    });

    await expect(
      session.login({ email: 'user@example.test', password: 'secret' }),
    ).resolves.toEqual({
      email: 'user@example.test',
      displayName: 'Perfil real',
    });
    expect(profileReader).toHaveBeenCalledWith(user);
    expect(persistence.write).toHaveBeenLastCalledWith({
      user: { email: 'user@example.test', displayName: 'Perfil real' },
      refreshToken: 'next-refresh',
    });
  });

  it('uses the authoritative profile name after registration', async () => {
    const persistence = createPersistence(null);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse(sessionResponse(), 201)),
      persistence,
      profileReader,
    });

    await expect(
      session.register({
        username: 'Nombre inicial',
        email: 'user@example.test',
        password: 'Password1',
      }),
    ).resolves.toEqual({
      email: 'user@example.test',
      displayName: 'Perfil real',
    });
    expect(persistence.write).toHaveBeenLastCalledWith({
      user: { email: 'user@example.test', displayName: 'Perfil real' },
      refreshToken: 'next-refresh',
    });
  });

  it('keeps the provisional name when the profile cannot be read', async () => {
    const persistence = createPersistence(null);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse(sessionResponse(), 201)),
      persistence,
      profileReader: vi
        .fn()
        .mockRejectedValue(new Error('profile unavailable')),
    });

    await expect(
      session.login({ email: 'user@example.test', password: 'secret' }),
    ).resolves.toEqual(user);
    expect(getActiveSession()?.accessToken).toBe('access-token');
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

  it('refreshes the restored presentation name from the profile', async () => {
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse(sessionResponse())),
      persistence,
      profileReader,
    });

    await expect(session.restore()).resolves.toEqual({
      email: 'user@example.test',
      displayName: 'Perfil real',
    });
    expect(getSessionState().user).toEqual({
      email: 'user@example.test',
      displayName: 'Perfil real',
    });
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

  it('preserves inaccessible storage so startup can offer a retry', async () => {
    const persistence = createPersistence();
    persistence.read.mockRejectedValueOnce(new Error('storage unavailable'));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>(),
      persistence,
    });

    await expect(session.restore()).rejects.toThrow('storage unavailable');
    expect(persistence.clear).not.toHaveBeenCalled();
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

describe('persistent Gateway session operation ordering', () => {
  it('serializes concurrent refreshes with rotated tokens', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const { fetchMock, responses } = controlledRequests(3);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    const refreshes = [session.refresh(), session.refresh(), session.refresh()];
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectRequest(fetchMock, 1, 'refresh', 'stored-refresh');
    expect(persistence.write).not.toHaveBeenCalled();

    responses[0]!.resolve(jsonResponse(sessionResponse('rotation-1')));
    await refreshes[0];
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectRequest(fetchMock, 2, 'refresh', 'rotation-1');

    responses[1]!.resolve(jsonResponse(sessionResponse('rotation-2')));
    await refreshes[1];
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expectRequest(fetchMock, 3, 'refresh', 'rotation-2');

    responses[2]!.resolve(jsonResponse(sessionResponse('rotation-3')));
    await Promise.all(refreshes);
    expect(await persistence.read()).toEqual({
      user,
      refreshToken: 'rotation-3',
    });
    expect(getSessionState()).toMatchObject({
      user,
      session: { refreshToken: 'rotation-3' },
    });
    expect(persistence.clear).not.toHaveBeenCalled();
  });

  it.each(['restore', 'refresh'] as const)(
    'orders overlapping restore and refresh with %s admitted first',
    async (firstOperation) => {
      activateStoredSession();
      const persistence = createPersistence();
      const { fetchMock, responses } = controlledRequests(2);
      const session = createPersistentGatewaySession({
        apiBaseUrl: 'https://gateway.example.test',
        fetch: fetchMock,
        persistence,
      });

      const first = session[firstOperation]();
      const second =
        firstOperation === 'restore' ? session.refresh() : session.restore();
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expectRequest(fetchMock, 1, 'refresh', 'stored-refresh');

      responses[0]!.resolve(jsonResponse(sessionResponse('rotation-1')));
      await first;
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expectRequest(fetchMock, 2, 'refresh', 'rotation-1');
      responses[1]!.resolve(jsonResponse(sessionResponse('rotation-2')));
      const secondResult = await second;
      expect(firstOperation === 'restore' ? await first : secondResult).toEqual(
        user,
      );
      expect(await persistence.read()).toEqual({
        user,
        refreshToken: 'rotation-2',
      });
      expect(getSessionState()).toMatchObject({
        user,
        session: {
          refreshToken: 'rotation-2',
          identity: { userId: 'user-id', sessionId: 'session-id' },
        },
      });
      expect(persistence.clear).not.toHaveBeenCalled();
    },
  );

  it('waits for persistence before admitting the next refresh', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const writeGate = deferred<void>();
    const write = persistence.write.getMockImplementation()!;
    persistence.write.mockImplementationOnce(async (record) => {
      await writeGate.promise;
      await write(record);
    });
    const { fetchMock, responses } = controlledRequests(2);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    const first = session.refresh();
    const second = session.refresh();
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    responses[0]!.resolve(jsonResponse(sessionResponse('rotation-1')));
    await flushMicrotasks();
    expect(persistence.write).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await persistence.read()).toEqual(stored);

    writeGate.resolve();
    await first;
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectRequest(fetchMock, 2, 'refresh', 'rotation-1');
    responses[1]!.resolve(jsonResponse(sessionResponse('rotation-2')));
    await second;
    expect(await persistence.read()).toEqual({
      user,
      refreshToken: 'rotation-2',
    });
    expect(getActiveSession()?.refreshToken).toBe('rotation-2');
    expect(persistence.clear).not.toHaveBeenCalled();
  });

  it('keeps restoration profile persistence inside its turn', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const profile = deferred<{
      displayName: string;
      avatarUrl: null;
      description: null;
      registeredAt: null;
    }>();
    const profileReader = vi.fn(() => profile.promise);
    const { fetchMock, responses } = controlledRequests(2);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
      profileReader,
    });

    const restoring = session.restore();
    const refreshing = session.refresh();
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    responses[0]!.resolve(jsonResponse(sessionResponse('restored-refresh')));
    await flushMicrotasks();
    expect(profileReader).toHaveBeenCalledWith(user);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    profile.resolve({
      displayName: 'Current profile',
      avatarUrl: null,
      description: null,
      registeredAt: null,
    });
    await expect(restoring).resolves.toEqual({
      ...user,
      displayName: 'Current profile',
    });
    await flushMicrotasks();
    expectRequest(fetchMock, 2, 'refresh', 'restored-refresh');
    responses[1]!.resolve(jsonResponse(sessionResponse('final-refresh')));
    await refreshing;
    expect(await persistence.read()).toEqual({
      user: { ...user, displayName: 'Current profile' },
      refreshToken: 'final-refresh',
    });
    expect(getSessionState()).toMatchObject({
      user: { ...user, displayName: 'Current profile' },
      session: { refreshToken: 'final-refresh' },
    });
  });

  it('clears credentials after an expired or revoked refresh', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 401)),
      persistence,
    });

    await expect(session.refresh()).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(await persistence.read()).toBeUndefined();
    expect(getSessionState()).toEqual({});
  });

  it('keeps credentials when a refresh fails without a rejection', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')),
      persistence,
    });

    await expect(session.refresh()).rejects.toBeDefined();
    expect(persistence.clear).not.toHaveBeenCalled();
    expect(await persistence.read()).toEqual(stored);
    expect(getSessionState().session).toBeDefined();
  });

  it('preserves the refresh error when cleanup fails', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    persistence.clear.mockRejectedValueOnce(new Error('storage unavailable'));
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 401)),
      persistence,
    });

    await expect(session.refresh()).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(getSessionState()).toEqual({});
  });

  it('runs queued login after failed refresh cleanup', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const clearing = deferred<void>();
    const clear = persistence.clear.getMockImplementation()!;
    persistence.clear.mockImplementationOnce(async () => {
      await clearing.promise;
      await clear();
    });
    const { fetchMock, responses } = controlledRequests(2);
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });

    const rejection = expect(session.refresh()).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
    const login = session.login({
      email: 'new@example.test',
      password: 'secret',
    });
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    responses[0]!.resolve(jsonResponse({}, 401));
    await flushMicrotasks();
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clearing.resolve();
    await rejection;
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    responses[1]!.resolve(jsonResponse(sessionResponse('new-refresh'), 201));
    await expect(login).resolves.toEqual({
      email: 'new@example.test',
      displayName: 'new',
    });
    expect(await persistence.read()).toEqual({
      user: { email: 'new@example.test', displayName: 'new' },
      refreshToken: 'new-refresh',
    });
    expect(getActiveSession()?.refreshToken).toBe('new-refresh');
    expect(persistence.clear).toHaveBeenCalledOnce();
  });

  it.each(['success', 'failure'] as const)(
    'waits for refresh and revokes the current token on logout %s',
    async (outcome) => {
      activateStoredSession();
      const persistence = createPersistence();
      const { fetchMock, responses } = controlledRequests(2);
      const session = createPersistentGatewaySession({
        apiBaseUrl: 'https://gateway.example.test',
        fetch: fetchMock,
        persistence,
      });

      const refreshing = session.refresh();
      const logout = session.logout();
      const completion =
        outcome === 'success'
          ? expect(logout).resolves.toBeUndefined()
          : expect(logout).rejects.toMatchObject({ code: 'network_error' });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(persistence.clear).not.toHaveBeenCalled();
      responses[0]!.resolve(jsonResponse(sessionResponse('rotated-refresh')));
      await refreshing;
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expectRequest(fetchMock, 2, 'current', 'rotated-refresh');
      expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');
      expect(persistence.clear).not.toHaveBeenCalled();

      if (outcome === 'success') {
        responses[1]!.resolve(new Response(null, { status: 204 }));
      } else {
        responses[1]!.reject(new TypeError('offline'));
      }
      await completion;
      if (outcome === 'success') {
        expect(await persistence.read()).toBeUndefined();
        expect(getSessionState()).toEqual({});
        expect(persistence.clear).toHaveBeenCalledOnce();
      } else {
        expect(await persistence.read()).toEqual({
          user,
          refreshToken: 'rotated-refresh',
        });
        expect(getActiveSession()?.refreshToken).toBe('rotated-refresh');
        expect(persistence.clear).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['login', 'register'] as const)(
    'persists a new %s only after refresh, revocation and local cleanup finish',
    async (authentication) => {
      activateStoredSession();
      const persistence = createPersistence();
      const clearing = deferred<void>();
      const clear = persistence.clear.getMockImplementation()!;
      persistence.clear.mockImplementationOnce(async () => {
        await clearing.promise;
        await clear();
      });
      const { fetchMock, responses } = controlledRequests(3);
      const session = createPersistentGatewaySession({
        apiBaseUrl: 'https://gateway.example.test',
        fetch: fetchMock,
        persistence,
      });
      const refreshing = session.refresh();
      const logout = session.logout();
      const input = {
        email: 'new@example.test',
        password: 'Password1',
        username: 'New member',
      };
      const authenticating = session[authentication](input);
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      responses[0]!.resolve(jsonResponse(sessionResponse('rotated-refresh')));
      await refreshing;
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expectRequest(fetchMock, 2, 'current', 'rotated-refresh');

      responses[1]!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
      expect(persistence.clear).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      clearing.resolve();
      await logout;
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2]?.[0]).toBe(
        authentication === 'login'
          ? 'https://gateway.example.test/api/v1/users/sessions'
          : 'https://gateway.example.test/api/v1/users',
      );
      responses[2]!.resolve(
        jsonResponse(
          {
            ...sessionResponse('new-refresh'),
            identity: {
              user_id: 'new-user',
              session_id: 'new-session',
              is_staff: false,
            },
          },
          201,
        ),
      );
      const expectedUser = {
        email: 'new@example.test',
        displayName: authentication === 'login' ? 'new' : 'New member',
      };
      await expect(authenticating).resolves.toEqual(expectedUser);
      expect(await persistence.read()).toEqual({
        user: expectedUser,
        refreshToken: 'new-refresh',
      });
      expect(getActiveSession()).toMatchObject({
        refreshToken: 'new-refresh',
        identity: { userId: 'new-user', sessionId: 'new-session' },
      });
      expect(persistence.clear).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['same user, new session', 'user-id', 'new-session'],
    ['new user, same session ID', 'new-user', 'session-id'],
    ['startup without identity', 'new-user', 'new-session'],
  ])(
    'discards queued renewals after identity replacement: %s',
    async (scenario, userId, sessionId) => {
      if (scenario !== 'startup without identity') activateStoredSession();
      const persistence = createPersistence();
      const { fetchMock, responses } = controlledRequests(1);
      const session = createPersistentGatewaySession({
        apiBaseUrl: 'https://gateway.example.test',
        fetch: fetchMock,
        persistence,
      });
      const login = session.login({
        email: 'new@example.test',
        password: 'secret',
      });
      const refreshing = session.refresh();
      const restoring = session.restore();
      // Observe early rejections while the login adapter is held; assert them below.
      void refreshing.catch(() => undefined);
      void restoring.catch(() => undefined);
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      responses[0]!.resolve(
        jsonResponse(
          {
            ...sessionResponse('new-refresh'),
            identity: {
              user_id: userId,
              session_id: sessionId,
              is_staff: false,
            },
          },
          201,
        ),
      );
      await login;
      await expect(refreshing).resolves.toBeUndefined();
      await expect(restoring).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(persistence.write).toHaveBeenCalledOnce();
      expect(persistence.clear).not.toHaveBeenCalled();
      expect(await persistence.read()).toEqual({
        user: { email: 'new@example.test', displayName: 'new' },
        refreshToken: 'new-refresh',
      });
      expect(getActiveSession()).toMatchObject({
        refreshToken: 'new-refresh',
        identity: { userId, sessionId },
      });
    },
  );

  it('discards queued renewals after the active session is removed', async () => {
    activateStoredSession();
    const persistence = createPersistence();
    const clearing = deferred<void>();
    const clear = persistence.clear.getMockImplementation()!;
    persistence.clear.mockImplementationOnce(async () => {
      await clearing.promise;
      await clear();
    });
    const fetchMock = vi.fn<typeof fetch>();
    const session = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: fetchMock,
      persistence,
    });
    const cleanup = session.clearLocal();
    const refreshing = session.refresh();
    const restoring = session.restore();
    void refreshing.catch(() => undefined);
    void restoring.catch(() => undefined);
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
    clearing.resolve();
    await cleanup;
    await expect(refreshing).resolves.toBeUndefined();
    await expect(restoring).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(persistence.write).not.toHaveBeenCalled();
    expect(await persistence.read()).toBeUndefined();
    expect(getSessionState()).toEqual({});
  });
});
