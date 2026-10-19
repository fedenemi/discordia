import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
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
