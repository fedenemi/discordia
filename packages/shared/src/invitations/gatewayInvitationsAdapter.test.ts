import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayInvitationsAdapter } from './gatewayInvitationsAdapter';
import { validateInvitationInput } from './invitations';

const server = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const user = '33333333-3333-4333-8333-333333333333';
const session = {
  accessToken: 'test-access',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: user, sessionId: 'login-1', isStaff: false },
};
const metadata = {
  id,
  server_id: server,
  created_by_user_id: user,
  created_at: '2026-09-22T16:00:00Z',
  expires_at: null,
  max_uses: null,
  use_count: 0,
  revoked_at: null,
};
const inviteUrl = `https://example.test/invite#token=${'a'.repeat(43)}`;
const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayInvitationsAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const page = () =>
  Response.json({ invitations: [metadata], next_cursor: null });

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

describe('invitation input contract', () => {
  it('maps durations to an exact deadline and never to unlimited', () => {
    const now = new Date('2026-09-22T16:00:00Z').getTime();
    expect(validateInvitationInput('never', '', now).input).toEqual({
      expiresAt: null,
      maxUses: null,
    });
    expect(validateInvitationInput('6h', '5', now).input).toEqual({
      expiresAt: '2026-09-22T22:00:00.000Z',
      maxUses: 5,
    });
    expect(
      validateInvitationInput('7d', '2147483647', now).input?.maxUses,
    ).toBe(2147483647);
  });
  it.each(['0', '-1', '1.5', '1e2', 'Infinity', '2147483648', 'text'])(
    'rejects invalid use limit %s',
    (value) => {
      expect(validateInvitationInput('never', value)).toMatchObject({
        input: undefined,
        usesError: expect.any(String),
      });
    },
  );
  it('rejects a duration outside the supported choices', () => {
    expect(validateInvitationInput('2h', '').input).toBeUndefined();
    expect(validateInvitationInput('2h', '').expiryError).toBeTruthy();
  });
});

describe('Gateway invitation boundary', () => {
  it('lists, creates, and revokes when throwIfAborted is unavailable', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      AbortSignal.prototype,
      'throwIfAborted',
    );
    Object.defineProperty(AbortSignal.prototype, 'throwIfAborted', {
      configurable: true,
      value: undefined,
    });
    try {
      fetcher
        .mockResolvedValueOnce(page())
        .mockResolvedValueOnce(
          Response.json(
            { invitation: metadata, invite_url: inviteUrl },
            { status: 201 },
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const adapter = client();

      await expect(adapter.list(server, null, signal())).resolves.toMatchObject(
        {
          invitations: [{ id }],
        },
      );
      await expect(
        adapter.create(server, { expiresAt: null, maxUses: null }, signal()),
      ).resolves.toMatchObject({ invitation: { id }, inviteUrl });
      await expect(
        adapter.revoke(server, id, signal()),
      ).resolves.toBeUndefined();
      expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
        'GET',
        'POST',
        'DELETE',
      ]);
    } finally {
      if (descriptor)
        Object.defineProperty(
          AbortSignal.prototype,
          'throwIfAborted',
          descriptor,
        );
      else
        delete (AbortSignal.prototype as { throwIfAborted?: unknown })
          .throwIfAborted;
    }
  });

  it('sends the approved create body and only the current bearer header', async () => {
    fetcher.mockResolvedValue(
      Response.json(
        { invitation: metadata, invite_url: inviteUrl },
        { status: 201 },
      ),
    );
    const result = await client().create(
      server,
      { expiresAt: null, maxUses: null },
      signal(),
    );
    expect(result.inviteUrl).toBe(inviteUrl);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${server}/invitations`,
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        body: JSON.stringify({ expires_at: null, max_uses: null }),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test-access',
          'Content-Type': 'application/json',
        },
      }),
    );
  });
  it('lists bounded metadata pages and never retains extra bearer fields', async () => {
    fetcher.mockResolvedValue(
      Response.json({
        invitations: [
          { ...metadata, token_hash: 'private', invite_url: inviteUrl },
        ],
        next_cursor: id,
      }),
    );
    const result = await client().list(server, id, signal());
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${server}/invitations?limit=20&cursor=${id}`,
    );
    expect(result).toMatchObject({
      nextCursor: id,
      invitations: [{ id, serverId: server }],
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('#token');
  });
  it('accepts repeated authorized 204 revocations without a body', async () => {
    fetcher.mockImplementation(async () => new Response(null, { status: 204 }));
    const adapter = client();
    await adapter.revoke(server, id, signal());
    await adapter.revoke(server, id, signal());
    expect(fetcher.mock.calls[0]).toEqual([
      `https://gateway.test/api/v1/servers/${server}/invitations/${id}`,
      expect.objectContaining({ method: 'DELETE' }),
    ]);
    expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
  });
  it.each([
    [401, 'session_expired'],
    [403, 'unavailable'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
    [503, 'service_unavailable'],
    [500, 'unexpected_response'],
  ])('maps GET %s safely', async (status, code) => {
    fetcher.mockResolvedValue(
      Response.json(
        { secret: 'must-not-escape' },
        { status: status as number },
      ),
    );
    await expect(client().list(server, null, signal())).rejects.toMatchObject({
      code,
    });
  });
  it.each([400, 500, 503])(
    'treats uncertain POST %s as non-retryable without acknowledgement',
    async (status) => {
      fetcher.mockResolvedValue(new Response(null, { status }));
      await expect(
        client().create(server, { expiresAt: null, maxUses: 1 }, signal()),
      ).rejects.toMatchObject({ code: 'creation_uncertain' });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('does not transmit without an authenticated session', async () => {
    clearActiveSession();
    await expect(client().list(server, null, signal())).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses a rotated access token while preserving the same login', async () => {
    fetcher.mockImplementation(async () => {
      setActiveSession({ ...session, accessToken: 'rotated' });
      return page();
    });
    const adapter = client();
    await adapter.list(server, null, signal());
    await adapter.list(server, null, signal());
    expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({
      Authorization: 'Bearer rotated',
    });
  });
  it.each(['logout', 'new-login'])(
    'rejects a late response after %s',
    async (change) => {
      fetcher.mockImplementation(async () => {
        if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'login-2' },
          });
        return Response.json(
          { invitation: metadata, invite_url: inviteUrl },
          { status: 201 },
        );
      });
      await expect(
        client().create(server, { expiresAt: null, maxUses: null }, signal()),
      ).rejects.toMatchObject({ code: 'session_expired' });
    },
  );
  it.each([
    { ...metadata, server_id: 'other-server' },
    { ...metadata, use_count: -1 },
    { ...metadata, max_uses: 1, use_count: 2 },
    { ...metadata, expires_at: 'not-a-date' },
    { ...metadata, created_at: '2026-09-22T16:00:00' },
    { ...metadata, id: 'not-a-uuid' },
  ])('rejects invalid or cross-server metadata', async (row) => {
    fetcher.mockResolvedValue(
      Response.json({ invitations: [row], next_cursor: null }),
    );
    await expect(client().list(server, null, signal())).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });
  it.each([
    'javascript:alert(1)',
    'http://example.test/invite#token=x',
    `https://user:password@example.test/#token=${'a'.repeat(43)}`,
    'not a url',
  ])('rejects unsafe link responses', async (url) => {
    fetcher.mockResolvedValue(
      Response.json({ invitation: metadata, invite_url: url }, { status: 201 }),
    );
    await expect(
      client().create(server, { expiresAt: null, maxUses: null }, signal()),
    ).rejects.toMatchObject({ code: 'creation_uncertain' });
  });
  it('accepts a loopback HTTP development link', async () => {
    fetcher.mockResolvedValue(
      Response.json(
        {
          invitation: metadata,
          invite_url: inviteUrl.replace(
            'https://example.test',
            'http://localhost:5173',
          ),
        },
        { status: 201 },
      ),
    );
    expect(
      (
        await client().create(
          server,
          { expiresAt: null, maxUses: null },
          signal(),
        )
      ).inviteUrl,
    ).toContain('http://localhost:5173');
  });
  it('rejects duplicate rows and a cursor outside the returned page', async () => {
    fetcher
      .mockResolvedValueOnce(
        Response.json({ invitations: [metadata, metadata], next_cursor: null }),
      )
      .mockResolvedValueOnce(
        Response.json({ invitations: [metadata], next_cursor: user }),
      );
    await expect(client().list(server, null, signal())).rejects.toMatchObject({
      code: 'unexpected_response',
    });
    await expect(client().list(server, null, signal())).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });
  it('does not retry a lost creation response', async () => {
    fetcher.mockRejectedValue(new TypeError('private network details'));
    await expect(
      client().create(server, { expiresAt: null, maxUses: null }, signal()),
    ).rejects.toMatchObject({ code: 'creation_uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('aborts a timed-out request and keeps failures secret-free', async () => {
    vi.useFakeTimers();
    fetcher.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('private timeout')),
          );
        }),
    );
    const result = client()
      .list(server, null, signal())
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toMatchObject({ code: 'network_error' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not send a cancelled command', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      client().create(
        server,
        { expiresAt: null, maxUses: null },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'creation_uncertain' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects a cancelled creation while reading its response', async () => {
    const controller = new AbortController();
    const response = Response.json(
      { invitation: metadata, invite_url: inviteUrl },
      { status: 201 },
    );
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      return { invitation: metadata, invite_url: inviteUrl };
    });
    fetcher.mockResolvedValue(response);

    await expect(
      client().create(
        server,
        { expiresAt: null, maxUses: null },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'creation_uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(response.json).toHaveBeenCalledOnce();
  });
});
