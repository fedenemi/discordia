import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  browserSessionSupport,
  challengeBody,
  deferred,
  json,
  sessionBody,
} from '../../test/session';
import { SessionStore } from './session';

let store: SessionStore;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  browserSessionSupport();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  store = new SessionStore();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('staff browser sessions', () => {
  it('uses cookie delivery, validates identity, and persists no credentials', async () => {
    fetchMock.mockResolvedValue(json(sessionBody()));
    await store.signIn('staff@example.test', 'password');
    expect(store.getSnapshot().status).toBe('authenticated');
    const [, options] = fetchMock.mock.calls[0]!;
    expect(options.credentials).toBe('include');
    expect(JSON.parse(options.body).refresh_token_delivery).toBe('cookie');
    expect(JSON.stringify(localStorage)).not.toContain('header.payload');
    expect(JSON.stringify(localStorage)).not.toContain('password');
  });

  it('denies a common account and revokes the session it just received', async () => {
    const body = sessionBody();
    body.identity.is_staff = false;
    fetchMock
      .mockResolvedValueOnce(json(body))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await store.signIn('member@example.test', 'password');
    expect(store.getSnapshot()).toMatchObject({
      status: 'denied',
      session: null,
      error: 'staff_required',
    });
    expect(fetchMock.mock.calls[1]![0]).toMatch(/sessions\/current$/);
    expect(fetchMock.mock.calls[1]![1].method).toBe('DELETE');
  });

  it('offers retry when cleanup of a rejected non-staff session fails', async () => {
    const body = sessionBody();
    body.identity.is_staff = false;
    fetchMock
      .mockResolvedValueOnce(json(body))
      .mockRejectedValueOnce(new TypeError('offline'));
    await store.signIn('member@example.test', 'password');
    expect(store.getSnapshot()).toMatchObject({
      status: 'denied',
      error: 'logout_failed',
    });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await store.signOut();
    expect(store.getSnapshot().status).toBe('anonymous');
  });

  it('restores from a cookie once even when startup is called twice', async () => {
    fetchMock.mockResolvedValue(json(sessionBody()));
    await Promise.all([store.start(), store.start()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toMatch(/sessions\/refresh$/);
    expect(fetchMock.mock.calls[0]![1].body).toBeUndefined();
    expect(store.getSnapshot().status).toBe('authenticated');
  });

  it('coalesces refreshes within a tab and serializes two different tabs', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise).mockResolvedValue(json(sessionBody()));
    const anotherTab = new SessionStore();
    const first = store.renew();
    const same = store.renew();
    const second = anotherTab.renew();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(same).toBe(first);
    pending.resolve(json(sessionBody()));
    await Promise.all([first, same, second]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(anotherTab.getSnapshot().status).toBe('authenticated');
  });

  it('clears a genuinely expired/revoked session, without retrying the refresh token', async () => {
    fetchMock.mockResolvedValue(json({ code: 'invalid_session' }, 401));
    await store.start();
    expect(store.getSnapshot().status).toBe('anonymous');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([403, 503])(
    'keeps credentials and blocks the panel after refresh returns %s',
    async status => {
      fetchMock.mockResolvedValueOnce(json(sessionBody()));
      await store.signIn('staff@example.test', 'password');
      const original = store.getSnapshot().session;
      fetchMock.mockResolvedValueOnce(
        json(
          {
            code: status === 403 ? 'untrusted_origin' : 'session_validation_unavailable',
          },
          status,
        ),
      );
      await store.renew();
      expect(store.getSnapshot()).toMatchObject({
        status: 'unavailable',
        session: original,
      });
      await expect(store.accessToken()).rejects.toMatchObject({ status: 503 });
    },
  );

  it('does not claim logout succeeded when the server cannot be reached', async () => {
    fetchMock
      .mockResolvedValueOnce(json(sessionBody()))
      .mockRejectedValueOnce(new TypeError('offline'));
    await store.signIn('staff@example.test', 'password');
    await store.signOut();
    expect(store.getSnapshot()).toMatchObject({
      status: 'authenticated',
      error: 'logout_failed',
    });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await store.signOut();
    expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', session: null });
  });

  it('does not resurrect a refresh response that arrived after logout began', async () => {
    fetchMock.mockResolvedValueOnce(json(sessionBody()));
    await store.signIn('staff@example.test', 'password');
    const pending = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const refresh = store.renew();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const logout = store.signOut();
    pending.resolve(json(sessionBody({ access_token: 'new.token.signature' })));
    await Promise.all([refresh, logout]);
    expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', session: null });
  });

  it('invalidates an old tab when the shared browser session changes', async () => {
    fetchMock.mockResolvedValueOnce(json(sessionBody()));
    await store.signIn('staff@example.test', 'password');
    const key = localStorage.key(0)!;
    localStorage.setItem(key, 'another-session');
    await expect(store.accessToken()).rejects.toMatchObject({ status: 401 });
    expect(store.getSnapshot().error).toBe('session_changed');
  });

  it.each([
    { identity: { is_staff: 'true' } },
    { refresh_token: 'must-not-be-readable' },
    { access_token: 'malformed' },
    { session_expires_at: 'yesterday' },
  ])('rejects a malformed or wrong-delivery response: %j', async changes => {
    fetchMock.mockResolvedValueOnce(json(sessionBody(changes)));
    await store.signIn('staff@example.test', 'password');
    expect(store.getSnapshot()).toMatchObject({
      status: 'anonymous',
      session: null,
      error: 'invalid_response',
    });
  });

  it('fails closed without Web Locks rather than racing cookie rotations', async () => {
    vi.stubGlobal('navigator', {});
    await store.start();
    expect(store.getSnapshot()).toMatchObject({
      status: 'unavailable',
      error: 'browser_unavailable',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('two-factor staff login', () => {
  async function challenged() {
    fetchMock.mockResolvedValueOnce(json(challengeBody(), 202));
    await store.signIn('staff@example.test', 'password');
  }
  function sentFactor(call: number) {
    const [url, options] = fetchMock.mock.calls[call]!;
    return { url, options, body: JSON.parse(options.body) };
  }

  it('waits for a code without a session and never persists the challenge', async () => {
    await challenged();
    expect(store.getSnapshot()).toEqual({
      status: 'challenge',
      session: null,
      error: null,
    });
    expect(JSON.stringify(localStorage)).not.toContain('first-factor-proof');
    expect(() => store.requireAccessToken()).toThrow('invalid_session');
  });

  it('completes the login with the challenge and a TOTP code over cookie delivery', async () => {
    await challenged();
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    await store.completeSecondFactor('totp', '123456');
    expect(store.getSnapshot().status).toBe('authenticated');
    const { url, options, body } = sentFactor(1);
    expect(url).toMatch(/\/v1\/users\/sessions\/two-factor$/);
    expect(options.method).toBe('POST');
    expect(options.credentials).toBe('include');
    expect(body).toEqual({ challenge: 'first-factor-proof', totp_code: '123456' });
  });

  it('sends a recovery code as the only factor', async () => {
    await challenged();
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    await store.completeSecondFactor('recovery', 'ABCD-EFGH');
    expect(sentFactor(1).body).toEqual({
      challenge: 'first-factor-proof',
      recovery_code: 'ABCD-EFGH',
    });
    expect(store.getSnapshot().status).toBe('authenticated');
  });

  it.each([
    [401, { code: 'invalid_two_factor_code' }, 'invalid_two_factor_code'],
    [422, { code: 'invalid_request' }, 'invalid_two_factor_code'],
    [429, { message: 'Too many two-factor authentication attempts.' }, 'rate_limited'],
  ])('keeps the challenge for another code after %s %j', async (status, body, error) => {
    await challenged();
    fetchMock.mockResolvedValueOnce(json(body, status));
    await store.completeSecondFactor('totp', '000000');
    expect(store.getSnapshot()).toEqual({ status: 'challenge', session: null, error });
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    await store.completeSecondFactor('totp', '123456');
    expect(sentFactor(2).body.challenge).toBe('first-factor-proof');
    expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', error: null });
  });

  it.each([
    [401, 'invalid_two_factor_challenge'],
    [429, 'two_factor_attempts_exceeded'],
    [503, 'two_factor_unavailable'],
  ])('requires a new password login after %s %s', async (status, code) => {
    await challenged();
    fetchMock.mockResolvedValueOnce(json({ code }, status));
    await store.completeSecondFactor('totp', '123456');
    expect(store.getSnapshot()).toEqual({
      status: 'anonymous',
      session: null,
      error: code,
    });
    await store.completeSecondFactor('totp', '123456');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replay a verification whose answer was lost', async () => {
    await challenged();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await store.completeSecondFactor('totp', '123456');
    expect(store.getSnapshot()).toMatchObject({
      status: 'anonymous',
      error: 'connection_failed',
    });
    await store.completeSecondFactor('totp', '123456');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends a single verification when the code is submitted twice', async () => {
    await challenged();
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    await Promise.all([
      store.completeSecondFactor('totp', '123456'),
      store.completeSecondFactor('totp', '123456'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().status).toBe('authenticated');
  });

  it('still denies and revokes a common account that passed both factors', async () => {
    await challenged();
    const body = sessionBody();
    body.identity.is_staff = false;
    fetchMock
      .mockResolvedValueOnce(json(body, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await store.completeSecondFactor('totp', '123456');
    expect(store.getSnapshot()).toMatchObject({
      status: 'denied',
      session: null,
      error: 'staff_required',
    });
    expect(fetchMock.mock.calls[2]![0]).toMatch(/sessions\/current$/);
    expect(fetchMock.mock.calls[2]![1].method).toBe('DELETE');
  });

  it('goes back to the password step and ignores a late verification answer', async () => {
    await challenged();
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const verification = store.completeSecondFactor('totp', '123456');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    store.cancelSecondFactor();
    pending.resolve(json(sessionBody(), 201));
    await verification;
    expect(store.getSnapshot()).toEqual({
      status: 'anonymous',
      session: null,
      error: null,
    });
    await store.completeSecondFactor('totp', '123456');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { challenge: '' },
    { challenge: 'x'.repeat(129) },
    { expires_at: 'soon' },
    { two_factor_required: false },
    { access_token: 'header.payload.signature' },
    { refresh_token: 'must-not-be-readable' },
  ])('rejects a malformed challenge: %j', async changes => {
    fetchMock.mockResolvedValueOnce(json(challengeBody(changes), 202));
    await store.signIn('staff@example.test', 'password');
    expect(store.getSnapshot()).toEqual({
      status: 'anonymous',
      session: null,
      error: 'invalid_response',
    });
  });
});
