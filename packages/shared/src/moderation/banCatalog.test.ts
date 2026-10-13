import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayModerationAdapter } from './gatewayModerationAdapter';
import { banResult, serverId, session, userId, wireBan } from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});
const signal = () => new AbortController().signal;
const wireRevoked = () => ({
  ...wireBan(),
  revoked_at: '2026-10-12T00:00:00Z',
  revoked_by_user_id: userId,
});
const wirePage = () => ({
  server_id: serverId,
  bans: [wireBan()],
  next_cursor: null,
});
describe('active ban Gateway contracts', () => {
  it('uses a protected bounded no-store page and preserves the cursor', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ ...wirePage(), next_cursor: banResult().id }),
      );
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const page = await client.listBans(serverId, null, signal());
    expect(page.nextCursor).toBe(banResult().id);
    expect(fetcher.mock.calls[0]).toEqual([
      `https://gateway.test/api/v1/servers/${serverId}/bans?limit=50`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: expect.objectContaining({
          Authorization: 'Bearer moderation-test-access',
        }),
      }),
    ]);
    await client.listBans(serverId, page.nextCursor, signal());
    expect(fetcher.mock.calls[1][0]).toContain(`&cursor=${banResult().id}`);
  });
  it.each([
    { server_id: userId },
    { next_cursor: 'invalid' },
    { bans: [wireBan(), wireBan()] },
    { bans: [wireRevoked()] },
    { bans: [], next_cursor: banResult().id },
    { bans: [{ ...wireBan(), revoked_by_user_id: userId }] },
    { bans: Array(51).fill(wireBan()) },
  ])('rejects malformed or non-active pages %j', async (override) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...wirePage(), ...override }));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.listBans(serverId, null, signal()),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });
  it('accepts an empty page and an idempotent revocation by another moderator', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...wirePage(), bans: [] }))
      .mockResolvedValueOnce(Response.json(wireRevoked()));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    expect((await client.listBans(serverId, null, signal())).bans).toEqual([]);
    expect(
      (await client.revokeBan(serverId, banResult().id, signal())).revokedBy,
    ).toBe(userId);
    const [url, input] = fetcher.mock.calls[1];
    expect(url).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/bans/${banResult().id}`,
    );
    expect(input?.method).toBe('DELETE');
    expect(input?.body).toBeUndefined();
  });
  it.each([
    {},
    wireBan(),
    { ...wireRevoked(), id: userId },
    { ...wireRevoked(), server_id: userId },
  ])('keeps malformed DELETE success uncertain %j', async (response) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(response));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [409, 'uncertain'],
    [422, 'invalid_input'],
    [500, 'uncertain'],
    [504, 'uncertain'],
  ] as const)('maps DELETE %i safely', async (status, code) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: 'private' }, { status }));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code });
  });
  it('does not replay a timed-out DELETE even when fetch ignores cancellation', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => new Promise(() => {}));
    const client = createGatewayModerationAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const pending = expect(
      client.revokeBan(serverId, banResult().id, signal()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
