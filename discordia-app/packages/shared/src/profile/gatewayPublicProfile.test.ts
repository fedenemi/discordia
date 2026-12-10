import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session, deferred } from '../notifications/unreadLive.test-support';
import { createGatewayPublicProfileAdapter } from './gatewayPublicProfile';

const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const cursor = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const profile = () => ({
  user_id: target,
  name: 'Ada',
  avatar: null,
  description: '',
});
const reply = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200 });
beforeEach(() => setActiveSession(session));
afterEach(clearActiveSession);

it('supports the browser native fetch receiver for profile and mutual-server reads', async () => {
  const fetcher = vi.fn<typeof fetch>(async function (this: unknown, input) {
    if (this !== undefined && this !== globalThis)
      throw new TypeError('Illegal invocation');
    return String(input).includes('/mutual/')
      ? reply({ servers: [], next_cursor: null })
      : reply(profile());
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    const adapter = createGatewayPublicProfileAdapter({
      apiBaseUrl: 'https://gateway.test',
    });
    await expect(
      adapter.readProfile(target, new AbortController().signal),
    ).resolves.toMatchObject({ userId: target, displayName: 'Ada' });
    await expect(
      adapter.readMutualServers(target, null, new AbortController().signal),
    ).resolves.toEqual({ servers: [], nextCursor: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('uses current bearer credentials and only protected owner routes with finite pages', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(reply(profile()))
    .mockResolvedValueOnce(reply({ servers: [], next_cursor: null }));
  const adapter = createGatewayPublicProfileAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
  await adapter.readProfile(target, new AbortController().signal);
  setActiveSession({ ...session, accessToken: 'renewed-test-token' });
  await adapter.readMutualServers(target, cursor, new AbortController().signal);
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    `https://gateway.test/api/v1/users/${target}/profile`,
    `https://gateway.test/api/v1/servers/mutual/${target}?limit=25&cursor=${cursor}`,
  ]);
  expect(fetcher.mock.calls[1][1]).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    headers: { Authorization: 'Bearer renewed-test-token' },
  });
});

it('discards a retired login even when identity changes on the same session object', async () => {
  const current = { ...session, identity: { ...session.identity } };
  setActiveSession(current);
  const pending = deferred<Response>();
  const adapter = createGatewayPublicProfileAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: vi.fn<typeof fetch>().mockReturnValue(pending.promise),
  });
  const request = adapter.readProfile(target, new AbortController().signal);
  current.identity = { ...current.identity, sessionId: cursor };
  setActiveSession(current);
  pending.resolve(reply(profile()));
  await expect(request).rejects.toThrow();
});

it('keeps token renewal valid and does not confuse unavailable targets with failures', async () => {
  const pending = deferred<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(pending.promise);
  const adapter = createGatewayPublicProfileAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const request = adapter.readProfile(target, new AbortController().signal);
  setActiveSession({ ...session, accessToken: 'renewed-test-token' });
  pending.resolve(reply(profile()));
  await expect(request).resolves.toMatchObject({ userId: target });
  fetcher.mockResolvedValue(
    new Response('private backend detail', { status: 404 }),
  );
  await expect(
    adapter.readProfile(target, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'not_found' });
  fetcher.mockResolvedValue(
    new Response('private backend detail', { status: 503 }),
  );
  await expect(
    adapter.readProfile(target, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'unavailable' });
});

it('rejects oversized UTF-8 metadata and pre-aborted or invalid targets before transmission', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      reply({ ...profile(), ignored_padding: '😀'.repeat(40000) }),
    );
  const adapter = createGatewayPublicProfileAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  await expect(
    adapter.readProfile(target, new AbortController().signal),
  ).rejects.toThrow();
  const stopped = new AbortController();
  stopped.abort();
  await expect(adapter.readProfile(target, stopped.signal)).rejects.toThrow();
  await expect(
    adapter.readProfile('invalid/path', new AbortController().signal),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('bounds a complete transport read to eight seconds without exposing network details', async () => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () =>
              reject(new DOMException('private network detail', 'AbortError')),
            { once: true },
          );
        }),
    );
    const adapter = createGatewayPublicProfileAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const rejected = expect(
      adapter.readProfile(target, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await vi.advanceTimersByTimeAsync(8000);
    await rejected;
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('reads public status through the current profile-summary contract', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      reply([
        { user_id: target, name: 'Ada', avatar: null, custom_status: 'Chess' },
      ]),
    );
  const adapter = createGatewayPublicProfileAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  await expect(
    adapter.readCustomStatus?.(target, new AbortController().signal),
  ).resolves.toBe('Chess');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledWith(
    'https://gateway.test/api/v1/users/profile-names',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ user_ids: [target] }),
    }),
  );
});
