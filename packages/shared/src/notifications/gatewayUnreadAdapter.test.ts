import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayUnreadAdapter } from './gatewayUnreadAdapter';
import { wireFixture } from './unreadLive.fixtures.test-support';

const serverId = '11111111-1111-4111-8111-111111111111';
const channelId = '22222222-2222-4222-8222-222222222222';
const session = {
  accessToken: 'test-access',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '33333333-3333-4333-8333-333333333333',
    sessionId: 'login-1',
    isStaff: false,
  },
};
const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayUnreadAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Gateway unread boundary', () => {
  it('accepts the canonical DIS-272 HTTP snapshot unchanged (T1 / AC1,2)', async () => {
    const body = wireFixture('valid/http-server-unread-snapshot.json');
    fetcher.mockResolvedValueOnce(Response.json(body));
    await expect(
      client().readServer(body.server_id as string, signal()),
    ).resolves.toEqual({
      serverId: body.server_id,
      hasUnread: body.has_unread,
      unreadChannelIds: body.unread_channel_ids,
    });
  });
  it('aborts unread GET at four seconds while preserving the existing write deadline (T2 / AC4)', async () => {
    vi.useFakeTimers();
    fetcher.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        }),
    );
    const adapter = client();
    const read = expect(
      adapter.readServer(serverId, signal()),
    ).rejects.toMatchObject({ code: 'network_error' });
    const write = expect(adapter.markAll!(signal())).rejects.toMatchObject({
      code: 'network_error',
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await read;
    await vi.advanceTimersByTimeAsync(11000);
    await write;
  });

  it('accepts 10000 sorted channel IDs but rejects 10001 without truncating (T2 / AC4)', async () => {
    const ids = Array.from(
      { length: 10001 },
      (_, index) =>
        `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
    );
    fetcher.mockResolvedValueOnce(
      Response.json({
        server_id: serverId,
        has_unread: true,
        unread_channel_ids: ids.slice(0, 10000),
      }),
    );
    expect(
      (await client().readServer(serverId, signal())).unreadChannelIds,
    ).toHaveLength(10000);
    fetcher.mockResolvedValueOnce(
      Response.json({
        server_id: serverId,
        has_unread: true,
        unread_channel_ids: ids,
      }),
    );
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'unexpected_response' },
    );
  });

  it.each([true, false])(
    'rejects responses above 512 KiB with Content-Length present=%s (T2 / AC4)',
    async (advertised) => {
      const body =
        ' '.repeat(512 * 1024) +
        JSON.stringify({
          server_id: serverId,
          has_unread: false,
          unread_channel_ids: [],
        });
      fetcher.mockResolvedValueOnce(
        new Response(body, {
          headers: advertised
            ? {
                'Content-Length': String(body.length),
                'Content-Type': 'application/json',
              }
            : { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        client().readServer(serverId, signal()),
      ).rejects.toMatchObject({ code: 'unexpected_response' });
    },
  );

  it('accepts the exact 512 KiB limit and counts actual bytes despite an understated header', async () => {
    const json = JSON.stringify({
      server_id: serverId,
      has_unread: false,
      unread_channel_ids: [],
    });
    const body = ' '.repeat(512 * 1024 - json.length) + json;
    fetcher.mockResolvedValueOnce(new Response(body));
    await expect(
      client().readServer(serverId, signal()),
    ).resolves.toMatchObject({ hasUnread: false });
    fetcher.mockResolvedValueOnce(
      new Response(` ${body}`, { headers: { 'Content-Length': '1' } }),
    );
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'unexpected_response' },
    );
  });

  it('keeps snapshot_scope_too_large a safe retryable failure (T2 / AC6)', async () => {
    fetcher.mockResolvedValueOnce(
      Response.json(
        { code: 'snapshot_scope_too_large', detail: 'private' },
        { status: 503 },
      ),
    );
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'service_unavailable', message: 'service_unavailable' },
    );
  });

  it('uses the current renewed token and rejects completion after logout (T2 / AC5)', async () => {
    setActiveSession({ ...session, accessToken: 'renewed-test-token' });
    fetcher.mockImplementation(async () => {
      clearActiveSession();
      return Response.json({
        server_id: serverId,
        has_unread: false,
        unread_channel_ids: [],
      });
    });
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'session_expired' },
    );
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer renewed-test-token',
    });
  });
  it('marks an exact viewed sequence through Gateway and reads the effective progress', async () => {
    fetcher.mockResolvedValue(
      Response.json({
        server_id: serverId,
        channel_id: channelId,
        read_sequence: '42',
      }),
    );
    await expect(
      client().markChannel!(serverId, channelId, 42, signal()),
    ).resolves.toBe(42);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/notifications/servers/${serverId}/channels/${channelId}/read-progress`,
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ sequence: '42' }),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test-access',
          'Content-Type': 'application/json',
        },
      }),
    );
  });

  it('marks all through Gateway without sending a client-selected boundary', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(client().markAll!(signal())).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://gateway.test/api/v1/notifications/read-all',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('body');
  });

  it('rejects a late mark-read response after login changes', async () => {
    fetcher.mockImplementation(async () => {
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'login-2' },
      });
      return Response.json({
        server_id: serverId,
        channel_id: channelId,
        read_sequence: '42',
      });
    });
    await expect(
      client().markChannel!(serverId, channelId, 42, signal()),
    ).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('reads one server snapshot through the authenticated Gateway route', async () => {
    fetcher.mockResolvedValue(
      Response.json({
        server_id: serverId,
        has_unread: true,
        unread_channel_ids: [channelId],
      }),
    );

    await expect(client().readServer(serverId, signal())).resolves.toEqual({
      serverId,
      hasUnread: true,
      unreadChannelIds: [channelId],
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/notifications/servers/${serverId}/unread?include_alert_state=true&include_mentions=true`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test-access',
        },
      }),
    );
  });

  it('does not depend on AbortSignal.throwIfAborted, which React Native may omit', async () => {
    const throwIfAborted = vi
      .spyOn(AbortSignal.prototype, 'throwIfAborted')
      .mockImplementation(() => {
        throw new TypeError('throwIfAborted is unavailable');
      });
    fetcher.mockResolvedValue(
      Response.json({
        server_id: serverId,
        has_unread: false,
        unread_channel_ids: [],
      }),
    );

    await expect(client().readServer(serverId, signal())).resolves.toEqual({
      serverId,
      hasUnread: false,
      unreadChannelIds: [],
    });
    expect(throwIfAborted).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'session_expired'],
    [403, 'unavailable'],
    [404, 'unavailable'],
    [429, 'service_unavailable'],
    [503, 'service_unavailable'],
    [500, 'unexpected_response'],
  ])(
    'maps status %s without exposing response details',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json({ detail: 'private' }, { status: status as number }),
      );
      await expect(
        client().readServer(serverId, signal()),
      ).rejects.toMatchObject({ code });
    },
  );

  it.each([
    { server_id: 'other', has_unread: true, unread_channel_ids: [channelId] },
    { server_id: serverId, has_unread: false, unread_channel_ids: [channelId] },
    {
      server_id: serverId,
      has_unread: true,
      unread_channel_ids: [channelId, channelId],
    },
    { server_id: serverId, has_unread: true, unread_channel_ids: [1] },
    { server_id: serverId, has_unread: true, unread_channel_ids: ['channel'] },
    {
      server_id: serverId,
      has_unread: true,
      unread_channel_ids: ['33333333-3333-4333-8333-333333333333', channelId],
    },
  ])('rejects malformed or inconsistent snapshots', async (body) => {
    fetcher.mockResolvedValue(Response.json(body));
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'unexpected_response' },
    );
  });

  it('does not transmit without a current session', async () => {
    clearActiveSession();
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'session_expired' },
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a late response after the login changes', async () => {
    fetcher.mockImplementation(async () => {
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'login-2' },
      });
      return Response.json({
        server_id: serverId,
        has_unread: false,
        unread_channel_ids: [],
      });
    });
    await expect(client().readServer(serverId, signal())).rejects.toMatchObject(
      { code: 'session_expired' },
    );
  });
});

describe('notification mute transport', () => {
  const policy = {
    membership_id: channelId,
    server_muted: true,
    muted_channel_ids: [],
    channel_sequences: { [channelId]: '7' },
  };
  it('opts in to validated alert metadata while keeping legacy unread values', async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        server_id: serverId,
        has_unread: true,
        unread_channel_ids: [channelId],
        alert_state: policy,
      }),
    );
    const result = await client().readServer(serverId, signal());
    expect(result.alertState?.serverMuted).toBe(true);
    expect(result.unreadChannelIds).toEqual([channelId]);
    expect(String(fetcher.mock.calls[0][0])).toContain(
      'include_alert_state=true',
    );
  });
  it('writes only a boolean to the selected server or channel using the current authenticated session', async () => {
    fetcher.mockImplementation(async () => Response.json(policy));
    await client().setMute!(serverId, undefined, true, signal());
    await client().setMute!(serverId, channelId, false, signal());
    expect(String(fetcher.mock.calls[0][0])).toMatch(/\/mute$/);
    expect(String(fetcher.mock.calls[1][0])).toContain(
      `/channels/${channelId}/mute`,
    );
    expect(fetcher.mock.calls[0][1]?.body).toBe('{"muted":true}');
    expect(fetcher.mock.calls[1][1]?.body).toBe('{"muted":false}');
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer test-access',
    });
  });
  it('does not accept a failed mutation as saved', async () => {
    fetcher.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(
      client().setMute!(serverId, undefined, true, signal()),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });
});

it('writes authoritative server/channel preferences and rejects legacy acknowledgements', async () => {
  const state = {
    membership_id: channelId,
    server_muted: false,
    muted_channel_ids: [],
    channel_sequences: {},
    server_preference: 'mentions',
    channel_preferences: {},
  };
  fetcher.mockResolvedValueOnce(Response.json(state));
  await client().setPreference!(serverId, channelId, null, signal());
  expect(fetcher.mock.calls[0][0]).toBe(
    `https://gateway.test/api/v1/notifications/servers/${serverId}/channels/${channelId}/preference`,
  );
  expect(fetcher.mock.calls[0][1]?.body).toBe('{"mode":null}');
  expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: 'Bearer test-access',
  });
  fetcher.mockResolvedValueOnce(
    Response.json({
      ...state,
      server_preference: undefined,
      channel_preferences: undefined,
    }),
  );
  await expect(
    client().setPreference!(serverId, undefined, 'none', signal()),
  ).rejects.toMatchObject({ code: 'unexpected_response' });
});
