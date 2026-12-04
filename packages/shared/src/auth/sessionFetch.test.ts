import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from './activeSession';
import {
  GatewaySessionError,
  type AuthenticatedSession,
} from './gatewaySessionClient';
import { createSessionFetch } from './sessionFetch';
import { createSessionRefresh } from './sessionRefresh';

const url = 'https://gateway.test/api/v1/servers';

function session(
  accessToken: string,
  identity: Partial<AuthenticatedSession['identity']> = {},
): AuthenticatedSession {
  return {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: 'u', sessionId: 's', isStaff: false, ...identity },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const rejected = () =>
  json(401, { code: 'invalid_session', message: 'Session is invalid.' });
const bearer = (token: string): RequestInit => ({
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
});
const sentToken = (init: RequestInit | undefined) =>
  new Headers(init?.headers).get('Authorization');

/** A Gateway that accepts only `valid` and answers everything else with 401. */
function gateway(valid: string) {
  return vi.fn<typeof fetch>(async (_input, init) =>
    sentToken(init) === `Bearer ${valid}`
      ? json(200, { ok: true })
      : rejected(),
  );
}

describe('createSessionFetch', () => {
  beforeEach(() => setActiveSession(session('old')));
  afterEach(() => clearActiveSession());

  it('returns accepted responses untouched without renewing', async () => {
    const refreshNow = vi.fn(async () => undefined);
    const guarded = createSessionFetch({ refreshNow, fetch: gateway('old') });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(200);
    expect(refreshNow).not.toHaveBeenCalled();
  });

  it('leaves a 401 that is not about the session to the feature that asked', async () => {
    const refreshNow = vi.fn(async () => undefined);
    const wrongPassword = vi.fn<typeof fetch>(async () =>
      json(401, { code: 'invalid_current_password' }),
    );
    const guarded = createSessionFetch({ refreshNow, fetch: wrongPassword });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      code: 'invalid_current_password',
    });
    expect(refreshNow).not.toHaveBeenCalled();
    expect(wrongPassword).toHaveBeenCalledTimes(1);
    expect(getActiveSession()).toBeDefined();
  });

  it('renews once and repeats the request with the new token', async () => {
    const transport = gateway('new');
    const refreshNow = vi.fn(async () => setActiveSession(session('new')));
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    const response = await guarded(url, {
      ...bearer('old'),
      method: 'POST',
      body: '{"name":"Equipo"}',
    });

    expect(response.status).toBe(200);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(2);
    const repeated = transport.mock.calls[1]![1];
    expect(sentToken(repeated)).toBe('Bearer new');
    expect(repeated?.method).toBe('POST');
    expect(repeated?.body).toBe('{"name":"Equipo"}');
    expect(new Headers(repeated?.headers).get('Accept')).toBe(
      'application/json',
    );
  });

  it('shares one renewal between requests that fail together', async () => {
    const transport = gateway('new');
    const refresh = vi.fn(async () => setActiveSession(session('new')));
    const owner = createSessionRefresh({ refresh, onInvalid: vi.fn() });
    const guarded = createSessionFetch({
      refreshNow: owner.refreshNow,
      fetch: transport,
    });

    const responses = await Promise.all(
      [1, 2, 3].map(() => guarded(url, bearer('old'))),
    );

    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('skips the renewal when the token was already replaced in flight', async () => {
    const transport = vi.fn<typeof fetch>(async (_input, init) => {
      if (sentToken(init) === 'Bearer new') return json(200, { ok: true });
      // Another request renewed the session while this one was travelling.
      setActiveSession(session('new'));
      return rejected();
    });
    const refreshNow = vi.fn(async () => undefined);
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(200);
    expect(refreshNow).not.toHaveBeenCalled();
  });

  it('ends the login and returns the rejection when the credential is refused', async () => {
    const transport = gateway('none');
    const onInvalid = vi.fn(clearActiveSession);
    const owner = createSessionRefresh({
      refresh: async () => {
        throw new GatewaySessionError('invalid_credentials', 'x');
      },
      onInvalid,
    });
    const guarded = createSessionFetch({
      refreshNow: owner.refreshNow,
      fetch: transport,
    });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: 'invalid_session',
    });
    expect(onInvalid).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(getActiveSession()).toBeUndefined();
  });

  it('keeps the login when the renewal could not be completed', async () => {
    const transport = gateway('none');
    const onInvalid = vi.fn();
    const owner = createSessionRefresh({
      refresh: async () => {
        throw new GatewaySessionError('network_error', 'x');
      },
      onInvalid,
    });
    const guarded = createSessionFetch({
      refreshNow: owner.refreshNow,
      fetch: transport,
    });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(401);
    expect(onInvalid).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(getActiveSession()?.accessToken).toBe('old');
  });

  it('never repeats a request under another login', async () => {
    const transport = vi.fn<typeof fetch>(async () => {
      // The user logged out and someone else signed in before the answer.
      setActiveSession(session('other', { userId: 'u2', sessionId: 's2' }));
      return rejected();
    });
    const refreshNow = vi.fn(async () => undefined);
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    const response = await guarded(url, bearer('old'));

    expect(response.status).toBe(401);
    expect(refreshNow).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('does not renew for an answer that arrives after logout', async () => {
    const transport = vi.fn<typeof fetch>(async () => {
      clearActiveSession();
      return rejected();
    });
    const refreshNow = vi.fn(async () => undefined);
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    expect((await guarded(url, bearer('old'))).status).toBe(401);
    expect(refreshNow).not.toHaveBeenCalled();
  });

  it('does not repeat a request its caller already abandoned', async () => {
    const controller = new AbortController();
    const transport = gateway('new');
    const refreshNow = vi.fn(async () => {
      setActiveSession(session('new'));
      controller.abort();
    });
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    const response = await guarded(url, {
      ...bearer('old'),
      signal: controller.signal,
    });

    expect(response.status).toBe(401);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('passes unauthenticated requests and unreadable 401 bodies through', async () => {
    const refreshNow = vi.fn(async () => undefined);
    const transport = vi.fn<typeof fetch>(
      async () => new Response('<html>', { status: 401 }),
    );
    const guarded = createSessionFetch({ refreshNow, fetch: transport });

    expect((await guarded(url)).status).toBe(401);
    expect((await guarded(url, bearer('old'))).status).toBe(401);
    expect(refreshNow).not.toHaveBeenCalled();
  });
});
