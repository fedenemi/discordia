import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayUnreadAdapter } from './gatewayUnreadAdapter';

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
afterEach(() => clearActiveSession());

describe('Gateway unread boundary', () => {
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
      `https://gateway.test/api/v1/notifications/servers/${serverId}/unread`,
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
