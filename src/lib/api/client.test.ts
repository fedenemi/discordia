import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';

let client: typeof import('./client');
let session: typeof import('../auth/session');
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  vi.resetModules();
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json(sessionBody()));
  vi.stubGlobal('fetch', fetchMock);
  session = await import('../auth/session');
  client = await import('./client');
  await session.sessionStore.signIn('staff@example.test', 'password');
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shared Gateway client', () => {
  it('sends the Bearer token to Gateway, replacing caller Authorization and omitting cookies', async () => {
    fetchMock.mockResolvedValueOnce(json({ rows: [] }));
    await expect(
      client.apiRequest('/v1/servers?page=1', { headers: { Authorization: 'forged' } }),
    ).resolves.toEqual({ rows: [] });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/v1\/servers\?page=1$/);
    expect(options.headers.get('Authorization')).toBe('Bearer header.payload.signature');
    expect(options.credentials).toBe('omit');
    expect(options.redirect).toBe('error');
  });

  it('renews once for concurrent invalid_session responses and replays with the replacement', async () => {
    const pending = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(() => Promise.resolve(json({ ok: true })));
    const first = client.apiRequest('/v1/servers/test');
    const second = client.apiRequest('/v1/servers/test');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    pending.resolve(json(sessionBody({ access_token: 'replacement.token.signature' })));
    await Promise.all([first, second]);
    const refreshes = fetchMock.mock.calls.filter(([url]) => url.endsWith('/refresh'));
    expect(refreshes).toHaveLength(1);
    expect(
      fetchMock.mock.calls
        .slice(-2)
        .every(
          ([, options]) =>
            options.headers.get('Authorization') === 'Bearer replacement.token.signature',
        ),
    ).toBe(true);
  });

  it.each([
    [403, 'staff_required'],
    [503, 'session_validation_unavailable'],
    [401, 'other_auth_failure'],
  ])('does not renew/replay a %s %s response', async (status, code) => {
    fetchMock.mockResolvedValueOnce(
      json({ code, message: 'private upstream details' }, status),
    );
    await expect(client.apiRequest('/v1/servers/test')).rejects.toMatchObject({
      status,
      code,
      message: code,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
  });

  it('does not retry an ambiguous network failure on a mutation', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(
      client.apiRequest('/v1/servers/test', { method: 'DELETE' }),
    ).rejects.toMatchObject({ status: 0, code: 'connection_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renews before sending an almost-expired access token', async () => {
    session.sessionStore.getSnapshot().session!.accessExpiresAt = Date.now() + 1_000;
    fetchMock
      .mockResolvedValueOnce(
        json(sessionBody({ access_token: 'replacement.token.signature' })),
      )
      .mockResolvedValueOnce(json({ ok: true }));
    await client.apiRequest('/v1/servers/test');
    expect(fetchMock.mock.calls[0]![0]).toMatch(/sessions\/refresh$/);
    expect(fetchMock.mock.calls[1]![1].headers.get('Authorization')).toBe(
      'Bearer replacement.token.signature',
    );
  });

  it('does not replay when renewal reveals a different browser session', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(
        json(
          sessionBody({
            identity: {
              ...sessionBody().identity,
              session_id: '00000000-0000-4000-8000-000000000099',
            },
          }),
        ),
      );
    await expect(client.apiRequest('/v1/servers/test')).rejects.toMatchObject({
      code: 'session_changed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
  });

  it('stops after a second invalid_session response', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(
        json(sessionBody({ access_token: 'replacement.token.signature' })),
      )
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    await expect(client.apiRequest('/v1/servers/test')).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(session.sessionStore.getSnapshot().status).toBe('anonymous');
  });

  it('does not replay an old user request under a newly logged-in identity', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(
      json(
        sessionBody({
          identity: {
            ...sessionBody().identity,
            session_id: '00000000-0000-4000-8000-000000000099',
          },
        }),
      ),
    );
    const operation = client.apiRequest('/v1/servers/test');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await session.sessionStore.signIn('other@example.test', 'password');
    pending.resolve(json({ code: 'invalid_session' }, 401));
    await expect(operation).rejects.toMatchObject({ code: 'session_changed' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
  });

  it.each([
    '/../elsewhere',
    '/v1/../../elsewhere',
    'https://other.example/v1/test',
    '/v1/%2e%2e/escape',
  ])('rejects paths that could leave the Gateway boundary: %s', async path => {
    await expect(client.apiRequest(path)).rejects.toMatchObject({
      code: 'invalid_api_path',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
