import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayChannelRoleOverridesAdapter } from './gatewayChannelRoleOverridesAdapter';
import type { ReplaceChannelRoleOverrides } from './channelRoleOverrides';
import {
  channelId,
  scope,
  snapshot,
  wire,
} from './channelRoleOverrides.testFixtures';
import { deferred, otherServerId, secondRoleId, session } from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayChannelRoleOverridesAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const input: ReplaceChannelRoleOverrides = {
  version: '1',
  allow: ['view_channels'],
  deny: ['send_messages'],
};
const read = (abortSignal = signal()) => client().read(scope, abortSignal);
const save = (abortSignal = signal()) =>
  client().replace(scope, input, abortSignal);
beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('channel role override Gateway boundary', () => {
  it('uses a protected uncached bodyless read and projects the scoped response', async () => {
    fetcher.mockResolvedValue(
      Response.json({ ...wire(), internal: 'not projected' }),
    );
    expect(await read()).toEqual(snapshot);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${scope.serverId}/channels/${channelId}/role-overrides/${scope.roleId}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer role-test-access',
        },
      },
    );
  });
  it('replaces complete sets, normalizes duplicates, and preserves large revisions losslessly', async () => {
    const version = '9007199254740993';
    fetcher.mockResolvedValue(
      Response.json(
        wire({
          ...snapshot,
          version,
          allow: ['add_reactions', 'view_channels'],
        }),
      ),
    );
    const result = await client().replace(
      scope,
      {
        ...input,
        version,
        allow: ['view_channels', 'add_reactions', 'view_channels'],
      },
      signal(),
    );
    expect(result.version).toBe(version);
    expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toEqual({
      version,
      allow: ['add_reactions', 'view_channels'],
      deny: ['send_messages'],
    });
    expect(fetcher.mock.calls[0][1]?.method).toBe('PUT');
    expect(
      new Headers(fetcher.mock.calls[0][1]?.headers).get('Content-Type'),
    ).toBe('application/json');
  });
  it('resets inheritance by replacing with empty sets at the observed revision', async () => {
    fetcher.mockResolvedValue(
      Response.json(wire({ ...snapshot, allow: [], deny: [], version: '2' })),
    );
    expect(
      await client().replace(
        scope,
        { version: '1', allow: [], deny: [] },
        signal(),
      ),
    ).toMatchObject({ allow: [], deny: [], version: '2' });
  });
  it.each([
    { ...input, allow: ['administrator'] },
    { ...input, deny: ['view_channels'] },
    { ...input, allow: null },
    { ...input, version: 1 },
    { ...input, version: '01' },
    { ...input, version: '0' },
    { ...input, version: '9223372036854775808' },
    { ...input, extra: true },
  ])('rejects malformed replacement before dispatch: %j', async (invalid) => {
    await expect(
      client().replace(scope, invalid as never, signal()),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['serverId', 'channelId', 'roleId'] as const)(
    'rejects malformed %s before dispatch',
    async (key) => {
      await expect(
        client().read({ ...scope, [key]: 'target/with?query' }, signal()),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it.each([
    { server_id: otherServerId },
    { role_id: secondRoleId },
    { channel_id: otherServerId },
    { version: 2 },
    { version: '0' },
    { access_version: 10 },
    { access_version: '9223372036854775808' },
    { allow: ['administrator'] },
    { allow: ['view_channels', 'view_channels'] },
    { deny: ['view_channels'] },
    { allow: ['view_channels', 'add_reactions'] },
    { deny: null },
  ])(
    'rejects malformed read and treats malformed save success as uncertain: %j',
    async (change) => {
      fetcher.mockImplementation(async () =>
        Response.json({ ...wire(), ...change }),
      );
      await expect(read()).rejects.toMatchObject({
        code: 'unexpected_response',
      });
      await expect(save()).rejects.toMatchObject({ code: 'update_uncertain' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );
  it('does not accept a save acknowledgement with a different desired set or older revision', async () => {
    fetcher.mockResolvedValueOnce(
      Response.json(wire({ ...snapshot, deny: [] })),
    );
    await expect(save()).rejects.toMatchObject({ code: 'update_uncertain' });
    fetcher.mockResolvedValueOnce(Response.json(wire()));
    await expect(
      client().replace(scope, { ...input, version: '2' }, signal()),
    ).rejects.toMatchObject({ code: 'update_uncertain' });
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
  ] as const)(
    'keeps definitive %s rejection separate from an uncertain write',
    async (status, code) => {
      fetcher.mockImplementation(async () => new Response(null, { status }));
      await expect(read()).rejects.toMatchObject({ code });
      await expect(save()).rejects.toMatchObject({ code });
    },
  );
  it.each([500, 502, 503, 504])(
    'never replays a write after %s',
    async (status) => {
      fetcher.mockImplementation(async () => new Response(null, { status }));
      await expect(read()).rejects.toMatchObject({
        code: 'service_unavailable',
      });
      await expect(save()).rejects.toMatchObject({ code: 'update_uncertain' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    ['Channel permissions version conflict', 'version_conflict'],
    ['Channel permissions version exhausted', 'conflict'],
    ['private upstream data', 'conflict'],
  ])(
    'classifies only the published conflict selector: %s',
    async (detail, code) => {
      fetcher.mockResolvedValue(Response.json({ detail }, { status: 409 }));
      await expect(save()).rejects.toMatchObject({ code });
    },
  );
  it('bounds stalled 409 parsing and preserves the known rejection', async () => {
    vi.useFakeTimers();
    fetcher.mockResolvedValue({
      status: 409,
      json: () => new Promise(() => {}),
    } as Response);
    const result = expect(save()).rejects.toMatchObject({ code: 'conflict' });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });
  it.each(['read', 'save'] as const)(
    'bounds ignored cancellation and stalled body parsing for %s',
    async (kind) => {
      vi.useFakeTimers();
      fetcher.mockResolvedValue({
        status: 200,
        json: () => new Promise(() => {}),
      } as Response);
      const result = expect(
        kind === 'read' ? read() : save(),
      ).rejects.toMatchObject({
        code: kind === 'read' ? 'network_error' : 'update_uncertain',
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await result;
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it('distinguishes cancellation before and after dispatch', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(save(controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(fetcher).not.toHaveBeenCalled();
    const active = new AbortController();
    fetcher.mockImplementation(() => new Promise(() => {}));
    const result = expect(save(active.signal)).rejects.toMatchObject({
      code: 'update_uncertain',
    });
    active.abort();
    await result;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each(['headers', 'body'] as const)(
    'rejects a replaced login during %s',
    async (phase) => {
      const response = deferred<Response>();
      const body = deferred<unknown>();
      fetcher.mockReturnValue(
        phase === 'headers'
          ? response.promise
          : Promise.resolve({
              status: 200,
              json: () => body.promise,
            } as Response),
      );
      const result = expect(read()).rejects.toMatchObject({
        code: 'session_expired',
      });
      await Promise.resolve();
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: secondRoleId },
      });
      response.resolve(Response.json(wire()));
      body.resolve(wire());
      await result;
    },
  );
  it('uses the latest token after same-login renewal and requires an active session', async () => {
    fetcher.mockImplementation(async () => Response.json(wire()));
    await read();
    setActiveSession({ ...session, accessToken: 'renewed-test-access' });
    await read();
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-test-access');
    clearActiveSession();
    await expect(read()).rejects.toMatchObject({ code: 'session_expired' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('keeps network failures safe and never retries a mutation', async () => {
    fetcher.mockRejectedValue(new Error('private transport data'));
    await expect(read()).rejects.toMatchObject({ code: 'network_error' });
    await expect(save()).rejects.toMatchObject({ code: 'update_uncertain' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
