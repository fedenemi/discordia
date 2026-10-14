import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayModerationAdapter } from './gatewayModerationAdapter';
import { validateBanReason } from './moderation';
import {
  command,
  serverId,
  session,
  userId,
  membershipId,
  wireBan,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayModerationAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const wirePage = {
  server_id: serverId,
  access_version: '9007199254740993',
  members: [
    { membership_id: membershipId, user_id: userId, current_mute: null },
  ],
  next_cursor: null,
};
beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

describe('moderation Gateway boundary', () => {
  it('preserves lossless versions and sends one protected bounded no-store roster read', async () => {
    fetcher.mockResolvedValue(Response.json(wirePage));
    const page = await client().list(serverId, null, signal());
    expect(page.accessVersion).toBe('9007199254740993');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/moderation/members?limit=50`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer moderation-test-access',
        },
      }),
    );
    expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
  });
  it('encodes the opaque cursor without interpreting its revision', async () => {
    fetcher.mockResolvedValue(Response.json(wirePage));
    await client().list(serverId, 'v1.a+b/=', signal());
    expect(fetcher.mock.calls[0][0]).toContain('&cursor=v1.a%2Bb%2F%3D');
  });
  it.each(['0', '01', '9223372036854775808', 12])(
    'rejects an invalid read revision %s',
    async (access_version) => {
      fetcher.mockResolvedValue(Response.json({ ...wirePage, access_version }));
      await expect(
        client().list(serverId, null, signal()),
      ).rejects.toMatchObject({ code: 'service_unavailable' });
    },
  );
  it('rejects a foreign scope and duplicate memberships', async () => {
    fetcher
      .mockResolvedValueOnce(Response.json({ ...wirePage, server_id: userId }))
      .mockResolvedValueOnce(
        Response.json({
          ...wirePage,
          members: [wirePage.members[0], wirePage.members[0]],
        }),
      );
    await expect(client().list(serverId, null, signal())).rejects.toThrow();
    await expect(client().list(serverId, null, signal())).rejects.toThrow();
  });
  it.each([200, 201])(
    'accepts a validated creation/replay with status %i',
    async (status) => {
      fetcher.mockResolvedValue(Response.json(wireBan(), { status }));
      expect((await client().ban(serverId, command, signal())).requestId).toBe(
        command.requestId,
      );
      expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
        user_id: userId,
        request_id: command.requestId,
        reason: command.reason,
      });
    },
  );
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [409, 'conflict'],
    [422, 'invalid_input'],
    [500, 'uncertain'],
  ])(
    'maps status %i without exposing upstream detail',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json(
          { detail: 'private backend traceback' },
          { status: status as number },
        ),
      );
      await expect(
        client().ban(serverId, command, signal()),
      ).rejects.toMatchObject({ code });
      await expect(
        client().ban(serverId, command, signal()),
      ).rejects.not.toThrow('private backend');
    },
  );
  it('does not retry a network failure and marks malformed success uncertain', async () => {
    fetcher
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValueOnce(Response.json({}));
    await expect(
      client().ban(serverId, command, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(
      client().ban(serverId, command, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
  });
  it('rejects an acknowledgement for another command or actor as uncertain', async () => {
    fetcher.mockResolvedValue(
      Response.json({ ...wireBan(), created_by_user_id: userId }),
    );
    await expect(
      client().ban(serverId, command, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
  });
  it('retains revoked replay state rather than interpreting it as active', async () => {
    fetcher.mockResolvedValue(
      Response.json({
        ...wireBan(),
        revoked_at: '2026-10-11T01:00:00Z',
        revoked_by_user_id: userId,
      }),
    );
    expect(
      (await client().ban(serverId, command, signal())).revokedAt,
    ).not.toBeNull();
  });
  it('uses the current-ban read without a target-membership requirement', async () => {
    fetcher.mockResolvedValue(Response.json(wireBan()));
    await client().current(serverId, userId, signal());
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/bans/${userId}/current`,
    );
  });
  it('applies, reconciles and revokes a temporary mute through retained identities', async () => {
    const muteId = '88888888-8888-4888-8888-888888888888';
    const muteCommand = {
      membershipId,
      requestId: '99999999-9999-4999-8999-999999999999',
      expiresAt: '2026-10-15T12:00:00Z',
      reason: null,
    } as const;
    const wireMute = {
      id: muteId,
      server_id: serverId,
      membership_id: membershipId,
      created_by_user_id: session.identity.userId,
      request_id: muteCommand.requestId,
      reason: null,
      created_at: '2026-10-15T11:00:00Z',
      expires_at: muteCommand.expiresAt,
      revoked_at: null,
      revoked_by_user_id: null,
    };
    fetcher
      .mockResolvedValueOnce(Response.json(wireMute, { status: 201 }))
      .mockResolvedValueOnce(Response.json(wireMute))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await client().applyMute(serverId, muteCommand, signal());
    await client().currentMute(serverId, membershipId, signal());
    await client().revokeMute(serverId, membershipId, muteId, signal());

    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
      request_id: muteCommand.requestId,
      expires_at: muteCommand.expiresAt,
      reason: null,
    });
    expect(fetcher.mock.calls[1][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/members/${membershipId}/mutes/current`,
    );
    expect(fetcher.mock.calls[2][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/members/${membershipId}/mutes/${muteId}`,
    );
  });
  it('bounds ignored cancellation and never sends a second write', async () => {
    vi.useFakeTimers();
    fetcher.mockImplementation(() => new Promise(() => {}));
    const pending = client().ban(serverId, command, signal());
    const assertion = expect(pending).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects pre-dispatch cancellation without issuing HTTP', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      client().ban(serverId, command, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('joins names by user ID through the existing Users batch lookup', async () => {
    fetcher.mockResolvedValue(
      Response.json([{ user_id: userId, name: 'Alex' }]),
    );
    expect((await client().names([userId, userId], signal())).get(userId)).toBe(
      'Alex',
    );
    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
      user_ids: [userId],
    });
  });
  it('counts code points and rejects raw oversized or null-byte reasons', () => {
    expect(validateBanReason('😀'.repeat(500))).toBeUndefined();
    expect(validateBanReason(' '.repeat(501))).toBeTruthy();
    expect(validateBanReason('bad\0reason')).toBeTruthy();
  });
});
