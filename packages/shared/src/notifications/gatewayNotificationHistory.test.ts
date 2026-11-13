import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session, deferred } from './unreadLive.test-support';
import { createGatewayNotificationHistoryAdapter } from './gatewayNotificationHistory';
const empty = () =>
  new Response(
    JSON.stringify({ items: [], next_cursor: null, lookback_days: 30 }),
    { status: 200 },
  );
beforeEach(() => setActiveSession(session));
afterEach(clearActiveSession);

it('supports the browser native fetch receiver for both history owners', async () => {
  const fetcher = vi.fn<typeof fetch>(async function (this: unknown) {
    if (this !== undefined && this !== globalThis)
      throw new TypeError('Illegal invocation');
    return empty();
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    const adapter = createGatewayNotificationHistoryAdapter({
      apiBaseUrl: 'https://gateway.test',
    });
    await expect(
      adapter.readMentions(null, new AbortController().signal),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      adapter.readDirect(null, new AbortController().signal),
    ).resolves.toMatchObject({ items: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps an in-flight result across token renewal and uses the renewed token on the next read', async () => {
  const pending = deferred<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(empty());
  const adapter = createGatewayNotificationHistoryAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const read = adapter.readMentions(null, new AbortController().signal);
  setActiveSession({ ...session, accessToken: 'renewed-test-token' });
  pending.resolve(empty());
  await expect(read).resolves.toMatchObject({ items: [] });
  await adapter.readDirect(null, new AbortController().signal);
  expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({
    Authorization: 'Bearer renewed-test-token',
  });
});

it('uses only the authenticated Gateway owner routes and cancellation', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(empty());
  const adapter = createGatewayNotificationHistoryAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
  const controller = new AbortController();
  await adapter.readMentions(null, controller.signal);
  expect(fetcher.mock.calls[0][0]).toBe(
    'https://gateway.test/api/v1/notifications/history?limit=25',
  );
  expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: `Bearer ${session.accessToken}`,
  });
  expect(fetcher.mock.calls[0][1]?.cache).toBe('no-store');
  fetcher.mockResolvedValue(empty());
  await adapter.readDirect(
    '10000000-0000-4000-8000-000000000001',
    controller.signal,
  );
  expect(fetcher.mock.calls[1][0]).toBe(
    'https://gateway.test/api/v1/messages/direct-conversations/recent-activity?limit=25&cursor=10000000-0000-4000-8000-000000000001',
  );
  controller.abort();
  await expect(adapter.readMentions(null, controller.signal)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('accepts token renewal but never returns a retired login result', async () => {
  const pending = deferred<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  const adapter = createGatewayNotificationHistoryAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const read = adapter.readDirect(null, new AbortController().signal);
  setActiveSession({
    ...session,
    identity: {
      ...session.identity,
      sessionId: '13000000-0000-4000-8000-000000000002',
    },
  });
  pending.resolve(empty());
  await expect(read).rejects.toThrow();
});

it('rejects unavailable, malformed and oversized bodies instead of inventing empty history', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const adapter = createGatewayNotificationHistoryAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  for (const response of [
    new Response('{}', { status: 503 }),
    new Response('invalid', { status: 200 }),
    new Response(' '.repeat(524289), { status: 200 }),
  ]) {
    fetcher.mockResolvedValue(response);
    await expect(
      adapter.readMentions(null, new AbortController().signal),
    ).rejects.toThrow();
  }
});

it('captures login primitives even when the caller replaces identity on the same session object', async () => {
  const current = { ...session, identity: { ...session.identity } };
  setActiveSession(current);
  const pending = deferred<Response>();
  const adapter = createGatewayNotificationHistoryAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: vi.fn<typeof fetch>().mockReturnValue(pending.promise),
  });
  const read = adapter.readMentions(null, new AbortController().signal);
  current.identity = {
    ...current.identity,
    sessionId: '13000000-0000-4000-8000-000000000002',
  };
  setActiveSession(current);
  pending.resolve(empty());
  await expect(read).rejects.toThrow();
});
