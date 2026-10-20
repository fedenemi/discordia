import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayUserBlocksAdapter } from './gatewayUserBlocksAdapter';
import { UserBlockError } from './userBlocks';

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => setActiveSession(session));
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

describe('Gateway user blocks adapter', () => {
  it('parses the bounded list and exact state through the authenticated Gateway path', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          blocks: [{ user_id: id(3), blocked_at: '2026-10-20T02:00:00Z' }],
          next_cursor: id(4),
        }),
      )
      .mockResolvedValueOnce(json({ blocked: true }));
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test/',
      fetch: fetcher,
    });
    await expect(
      adapter.list(null, new AbortController().signal),
    ).resolves.toEqual({
      blocks: [{ userId: id(3), blockedAt: '2026-10-20T02:00:00Z' }],
      nextCursor: id(4),
    });
    await expect(
      adapter.state(id(3), new AbortController().signal),
    ).resolves.toBe(true);
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/users/me/blocks?limit=50',
    );
    expect(fetcher.mock.calls[1][0]).toBe(
      `https://gateway.test/api/v1/users/me/blocks/${id(3)}`,
    );
    expect(fetcher.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({
          Authorization: 'Bearer access-token',
        }),
      }),
    );
  });

  it('uses idempotent PUT and DELETE without inventing a request body', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await adapter.block(id(3), new AbortController().signal);
    await adapter.unblock(id(3), new AbortController().signal);
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
      'PUT',
      'DELETE',
    ]);
    expect(
      fetcher.mock.calls.every(([, init]) => init.body === undefined),
    ).toBe(true);
  });

  it.each([
    [{ blocks: [], next_cursor: id(2) }],
    [
      {
        blocks: [{ user_id: 'invalid', blocked_at: '2026-10-20T02:00:00Z' }],
        next_cursor: null,
      },
    ],
    [
      {
        blocks: [{ user_id: id(3), blocked_at: 'not-a-date' }],
        next_cursor: null,
      },
    ],
    [{ blocked: 'yes' }],
  ])('rejects malformed authoritative responses: %j', async (body) => {
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: vi.fn().mockResolvedValue(json(body)),
    });
    const operation =
      'blocked' in (body as Record<string, unknown>)
        ? adapter.state(id(3), new AbortController().signal)
        : adapter.list(null, new AbortController().signal);
    await expect(operation).rejects.toMatchObject({
      code: 'service_unavailable',
    });
  });

  it('classifies target, cursor, session and uncertain write failures neutrally', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({}, 422))
      .mockResolvedValueOnce(json({}, 401))
      .mockRejectedValueOnce(new Error('private upstream detail'));
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      adapter.block(id(3), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'target_not_found' });
    await expect(
      adapter.list(id(4), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
    await expect(
      adapter.state(id(3), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'session_expired' });
    await expect(
      adapter.unblock(id(3), new AbortController().signal),
    ).rejects.toEqual(new UserBlockError('uncertain'));
  });

  it('rejects late results after login replacement but permits token rotation', async () => {
    const fetcher = vi.fn().mockImplementationOnce(async () => {
      setActiveSession({ ...session, accessToken: 'renewed' });
      return json({ blocked: false });
    });
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      adapter.state(id(3), new AbortController().signal),
    ).resolves.toBe(false);
    fetcher.mockImplementationOnce(async () => {
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: id(99) },
      });
      return json({ blocked: false });
    });
    await expect(
      adapter.state(id(3), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('bounds a stalled write and keeps its result uncertain', async () => {
    vi.useFakeTimers();
    const adapter = createGatewayUserBlocksAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: vi.fn(() => new Promise<Response>(() => undefined)),
    });
    const pending = adapter.block(id(3), new AbortController().signal);
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
  });
});
