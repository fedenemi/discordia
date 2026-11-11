import { router } from 'expo-router';
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearActiveSession,
  createPersistentGatewaySession,
  getActiveSession,
  getSessionState,
  isTwoFactorLoginChallenge,
  setActiveSession,
  setAuthenticatedUser,
  type AuthenticatedSession,
  type PersistentGatewaySession,
  type PersistentSessionRecord,
} from '@discordia/shared';

import {
  clearNativeInvitation,
  readNativeInvitation,
  rememberNativeInvitation,
} from './nativeInvitation';
import { useMobileSessionLifecycle } from './useMobileSessionLifecycle';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const sessionAdapter = vi.hoisted(() => ({
  current: undefined as PersistentGatewaySession | undefined,
}));

vi.mock('expo-router', () => ({
  router: { replace: vi.fn() },
}));

vi.mock('./mobileGatewaySession', () => ({
  get mobileGatewaySession() {
    return sessionAdapter.current;
  },
}));

const push = vi.hoisted(() => ({ unregister: vi.fn(async () => undefined) }));
vi.mock('./mobilePushDevice', () => ({
  unregisterMobilePushDevice: push.unregister,
}));

vi.mock('./nativeInvitation', async importOriginal => {
  const original = await importOriginal<typeof import('./nativeInvitation')>();
  return {
    ...original,
    clearNativeInvitation: vi.fn(original.clearNativeInvitation),
  };
});

const user = { email: 'user@example.test', displayName: 'User' };
const invitation = 'a'.repeat(43);
const views: Root[] = [];
const lifecycles: ReturnType<typeof useMobileSessionLifecycle>[] = [];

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
  // Deferred adapters stay blocked while already admitted work progresses.
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

function activeSession(
  refreshToken = 'stored-refresh',
  sessionId = 'session-id',
  expiresIn = 120_000,
): AuthenticatedSession {
  return {
    accessToken: 'access-token',
    refreshToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + expiresIn).toISOString(),
    sessionExpiresAt: '2026-10-06T12:00:00Z',
    identity: { userId: 'user-id', sessionId, isStaff: false },
  };
}

function sessionResponse(
  refreshToken = 'rotated-refresh',
  sessionId = 'session-id',
  expiresIn = 120_000,
) {
  const session = activeSession(refreshToken, sessionId, expiresIn);
  return {
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
    token_type: session.tokenType,
    access_token_expires_at: session.accessTokenExpiresAt,
    session_expires_at: session.sessionExpiresAt,
    identity: {
      user_id: session.identity.userId,
      session_id: session.identity.sessionId,
      is_staff: false,
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function prepareSession() {
  let stored: PersistentSessionRecord | undefined = {
    user,
    refreshToken: 'stored-refresh',
  };
  const persistence = {
    clear: vi.fn(async () => {
      stored = undefined;
    }),
    read: vi.fn(async () => stored),
    write: vi.fn(async (record: PersistentSessionRecord) => {
      stored = record;
    }),
  };
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
    throw new Error('Unexpected Gateway request');
  });
  const session = createPersistentGatewaySession({
    apiBaseUrl: 'https://gateway.example.test',
    fetch: fetchMock,
    persistence,
  });
  sessionAdapter.current = session;
  setActiveSession(activeSession());
  setAuthenticatedUser(user);
  rememberNativeInvitation(`discordia://invite#token=${invitation}`);
  return { session, fetchMock, persistence };
}

function LifecycleProbe({ index }: { index: number }) {
  const lifecycle = useMobileSessionLifecycle();
  useLayoutEffect(() => {
    lifecycles[index] = lifecycle;
  }, [index, lifecycle]);
  return null;
}

async function mount(count = 1) {
  const view = createRoot();
  views.push(view);
  await act(async () => {
    view.render(
      <>
        {Array.from({ length: count }, (_, index) => (
          <LifecycleProbe key={index} index={index} />
        ))}
      </>,
    );
  });
  return view;
}

async function settle(action: () => void) {
  await act(async () => {
    action();
    await flushMicrotasks();
  });
}

async function advance(milliseconds: number) {
  await settle(() => vi.advanceTimersByTime(milliseconds));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-29T12:00:00Z'));
});

afterEach(async () => {
  await act(async () => {
    for (const view of views.splice(0)) view.unmount();
  });
  clearActiveSession();
  clearNativeInvitation();
  lifecycles.length = 0;
  sessionAdapter.current = undefined;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('Mobile session lifecycle', () => {
  it('keeps both hooks authenticated when their timers expire', async () => {
    const { fetchMock, persistence } = prepareSession();
    const firstResponse = deferred<Response>();
    const secondResponse = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => firstResponse.promise)
      .mockImplementationOnce(() => secondResponse.promise);
    await mount(2);

    await advance(59_999);
    expect(fetchMock).not.toHaveBeenCalled();
    await advance(1);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ refresh_token: 'stored-refresh' }),
    );

    await settle(() => {
      firstResponse.resolve(jsonResponse(sessionResponse('rotation-1')));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ refresh_token: 'rotation-1' }),
    );
    await settle(() => {
      secondResponse.resolve(jsonResponse(sessionResponse('rotation-2')));
    });

    expect(getSessionState()).toMatchObject({
      user,
      session: { refreshToken: 'rotation-2' },
    });
    expect(await persistence.read()).toEqual({ user, refreshToken: 'rotation-2' });
    expect(persistence.clear).not.toHaveBeenCalled();
    expect(clearNativeInvitation).not.toHaveBeenCalled();
    expect(readNativeInvitation()).toBe(invitation);
    expect(router.replace).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(2);
  });

  it('reschedules from renewed expiry and cancels on unmount', async () => {
    const { fetchMock } = prepareSession();
    const firstResponse = deferred<Response>();
    const secondResponse = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => firstResponse.promise)
      .mockImplementationOnce(() => secondResponse.promise);
    const view = await mount();

    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    await settle(() => {
      firstResponse.resolve(
        jsonResponse(sessionResponse('rotation-1', 'session-id', 180_000)),
      );
    });
    expect(vi.getTimerCount()).toBe(1);
    await advance(119_999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await settle(() => {
      secondResponse.resolve(jsonResponse(sessionResponse('rotation-2')));
    });
    await act(async () => view.unmount());
    views.splice(views.indexOf(view), 1);
    expect(vi.getTimerCount()).toBe(0);
    await advance(300_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('cancels every mounted hook timer during cleanup', async () => {
    const { fetchMock } = prepareSession();
    const view = await mount(2);
    expect(vi.getTimerCount()).toBe(2);
    await act(async () => view.unmount());
    views.splice(views.indexOf(view), 1);

    expect(vi.getTimerCount()).toBe(0);
    await advance(300_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a stale timer before effect cleanup', async () => {
    const { fetchMock } = prepareSession();
    await mount();

    await settle(() => {
      setActiveSession(activeSession('new-refresh', 'new-session', 240_000));
      // Fire the old timer in this turn, before React commits the new effect.
      vi.advanceTimersByTime(60_000);
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(getActiveSession()).toMatchObject({
      refreshToken: 'new-refresh',
      identity: { sessionId: 'new-session' },
    });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('clears a rejected session and invitation before login', async () => {
    const { fetchMock, persistence } = prepareSession();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 401));
    await mount();

    await advance(60_000);

    expect(getSessionState()).toEqual({});
    expect(await persistence.read()).toBeUndefined();
    expect(persistence.clear).toHaveBeenCalledOnce();
    expect(clearNativeInvitation).toHaveBeenCalledOnce();
    expect(readNativeInvitation()).toBeUndefined();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves a new login when an old refresh rejects', async () => {
    const { session, fetchMock, persistence } = prepareSession();
    const oldRefresh = deferred<void>();
    const refreshing = vi.spyOn(session, 'refresh').mockImplementation(() => {
      return oldRefresh.promise;
    });
    await mount();
    await advance(60_000);
    expect(refreshing).toHaveBeenCalledOnce();

    fetchMock.mockResolvedValueOnce(
      jsonResponse(sessionResponse('new-refresh', 'new-session', 240_000), 201),
    );
    await act(async () => {
      const newUser = await session.login({
        email: 'new@example.test',
        password: 'secret',
      });
      if (isTwoFactorLoginChallenge(newUser))
        throw new Error('ordinary session expected');
      setAuthenticatedUser(newUser);
      rememberNativeInvitation(`discordia://invite#token=${invitation}`);
    });
    await settle(() => {
      oldRefresh.reject(new Error('Old session was revoked'));
    });

    expect(getSessionState()).toMatchObject({
      user: { email: 'new@example.test', displayName: 'new' },
      session: {
        refreshToken: 'new-refresh',
        identity: { sessionId: 'new-session' },
      },
    });
    expect(await persistence.read()).toEqual({
      user: { email: 'new@example.test', displayName: 'new' },
      refreshToken: 'new-refresh',
    });
    expect(persistence.clear).not.toHaveBeenCalled();
    expect(clearNativeInvitation).not.toHaveBeenCalled();
    expect(readNativeInvitation()).toBe(invitation);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'] as const)(
    'waits for refresh during logout and handles revocation %s',
    async outcome => {
      const { fetchMock, persistence } = prepareSession();
      const refreshResponse = deferred<Response>();
      const revokeResponse = deferred<Response>();
      fetchMock
        .mockImplementationOnce(() => refreshResponse.promise)
        .mockImplementationOnce(() => revokeResponse.promise);
      await mount();
      await advance(60_000);
      let logout!: Promise<void>;
      await settle(() => {
        logout = lifecycles[0]!.logout();
      });
      expect(lifecycles[0]?.logoutBusy).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(persistence.clear).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();

      await settle(() => {
        refreshResponse.resolve(jsonResponse(sessionResponse('rotated-refresh')));
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        'https://gateway.example.test/api/v1/users/sessions/current',
        expect.objectContaining({
          method: 'DELETE',
          body: JSON.stringify({ refresh_token: 'rotated-refresh' }),
        }),
      );
      expect(persistence.clear).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      await act(async () => {
        if (outcome === 'success') {
          revokeResponse.resolve(new Response(null, { status: 204 }));
        } else {
          revokeResponse.reject(new TypeError('offline'));
        }
        await logout;
      });

      expect(lifecycles[0]?.logoutBusy).toBe(false);
      if (outcome === 'success') {
        expect(persistence.clear).toHaveBeenCalledOnce();
        expect(getSessionState()).toEqual({});
        expect(await persistence.read()).toBeUndefined();
        expect(clearNativeInvitation).toHaveBeenCalledOnce();
        expect(readNativeInvitation()).toBeUndefined();
        expect(router.replace).toHaveBeenCalledExactlyOnceWith('/');
        expect(lifecycles[0]?.logoutError).toBe('');
      } else {
        expect(getSessionState()).toMatchObject({
          user,
          session: { refreshToken: 'rotated-refresh' },
        });
        expect(await persistence.read()).toEqual({
          user,
          refreshToken: 'rotated-refresh',
        });
        expect(persistence.clear).not.toHaveBeenCalled();
        expect(clearNativeInvitation).not.toHaveBeenCalled();
        expect(readNativeInvitation()).toBe(invitation);
        expect(router.replace).not.toHaveBeenCalled();
        expect(lifecycles[0]?.logoutError).toBe(
          'No pudimos cerrar la sesión. Intentá nuevamente.',
        );
      }
    },
  );

  it('keeps a newer authentication when an older logout completes', async () => {
    const { session, fetchMock, persistence } = prepareSession();
    const oldLogout = deferred<void>();
    vi.spyOn(session, 'logout').mockImplementation(() => oldLogout.promise);
    await mount();
    let logout!: Promise<void>;
    await settle(() => {
      logout = lifecycles[0]!.logout();
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(sessionResponse('new-refresh', 'new-session', 240_000), 201),
    );
    await act(async () => {
      const newUser = await session.login({
        email: 'new@example.test',
        password: 'secret',
      });
      if (isTwoFactorLoginChallenge(newUser))
        throw new Error('ordinary session expected');
      setAuthenticatedUser(newUser);
      rememberNativeInvitation(`discordia://invite#token=${invitation}`);
    });
    await act(async () => {
      oldLogout.resolve();
      await logout;
    });

    expect(getSessionState()).toMatchObject({
      user: { email: 'new@example.test', displayName: 'new' },
      session: { refreshToken: 'new-refresh' },
    });
    expect(await persistence.read()).toMatchObject({ refreshToken: 'new-refresh' });
    expect(persistence.clear).not.toHaveBeenCalled();
    expect(clearNativeInvitation).not.toHaveBeenCalled();
    expect(readNativeInvitation()).toBe(invitation);
    expect(router.replace).not.toHaveBeenCalled();
    expect(lifecycles[0]?.logoutBusy).toBe(false);
    expect(lifecycles[0]?.logoutError).toBe('');
  });

  it('unregisters this push installation before revoking the session', async () => {
    const { session } = prepareSession();
    const order: string[] = [];
    push.unregister.mockImplementationOnce(async () => {
      order.push('push');
    });
    vi.spyOn(session, 'logout').mockImplementation(async () => {
      order.push('logout');
      clearActiveSession();
    });
    await mount();
    await act(async () => {
      await lifecycles[0]!.logout();
    });
    expect(order).toEqual(['push', 'logout']);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/');
  });
});
