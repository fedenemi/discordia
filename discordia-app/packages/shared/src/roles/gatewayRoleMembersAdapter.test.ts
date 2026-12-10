import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import {
  deferred,
  member,
  membershipId,
  roleId,
  secondMember,
  secondMembershipId,
  secondWireMember,
  serverId,
  session,
  wireMember,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const page = (
  members: readonly unknown[] = [wireMember],
  next_cursor: unknown = null,
) => Response.json({ members, next_cursor });
const read = (cursor: string | null = null, abortSignal = signal()) =>
  client().listMembers(serverId, roleId, cursor, abortSignal);

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Gateway role-member transport', () => {
  it('sends one bounded authenticated no-store Gateway read and projects only references', async () => {
    fetcher.mockResolvedValue(
      page(
        [
          {
            ...wireMember,
            email: 'private@example.test',
            assigned_at: 'private',
            profile: { bio: 'private' },
          },
        ],
        membershipId,
      ),
    );
    expect(await read()).toEqual({
      members: [member],
      nextCursor: membershipId,
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/roles/${roleId}/members?limit=50`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer role-test-access',
        },
      }),
    );
    const init = fetcher.mock.calls[0][1];
    expect(init?.body).toBeUndefined();
    expect(init?.credentials).not.toBe('include');
    const keys: string[] = [];
    new Headers(init?.headers).forEach((_value, key) => keys.push(key));
    expect(keys.some((key) => key.startsWith('x-discordia-'))).toBe(false);
  });
  it('reads exactly one continuation without fetching all pages or enriching profiles', async () => {
    fetcher.mockResolvedValue(page([secondWireMember], secondMembershipId));
    expect(await read(membershipId)).toEqual({
      members: [secondMember],
      nextCursor: secondMembershipId,
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/roles/${roleId}/members?limit=50&cursor=${membershipId}`,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('encodes both scopes and untrusted cursor characters', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 422 }));
    await expect(
      client().listMembers(
        'server/with?query',
        'role/with?query',
        'bad&limit=100',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/servers/server%2Fwith%3Fquery/roles/role%2Fwith%3Fquery/members?limit=50&cursor=bad%26limit%3D100',
    );
  });
  it('accepts successful empty and a maximum-size page without inventing defaults', async () => {
    const members = Array.from({ length: 50 }, (_, index) => ({
      membership_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      user_id: member.userId,
    }));
    fetcher
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page(members, members.at(-1)?.membership_id));
    expect(await read()).toEqual({ members: [], nextCursor: null });
    expect((await read()).members).toHaveLength(50);
  });
  it('preserves membership incarnations even when user references are equal', async () => {
    fetcher.mockResolvedValue(page([wireMember, secondWireMember]));
    expect((await read()).members).toEqual([member, secondMember]);
  });
});

const malformedRows: [string, unknown][] = Object.keys(wireMember).flatMap<
  [string, unknown]
>((field) => {
  const missing: Record<string, unknown> = { ...wireMember };
  delete missing[field];
  return [
    [`missing ${field}`, missing],
    [`null ${field}`, { ...wireMember, [field]: null }],
    [`wrong type ${field}`, { ...wireMember, [field]: 1 }],
  ];
});
for (const field of Object.keys(wireMember)) {
  for (const value of [
    '',
    'not-a-uuid',
    '00000000-0000-4000-8000-00000000ABCD',
    '00000000000040008000000000001175',
  ]) {
    malformedRows.push([
      `noncanonical ${field}: ${value}`,
      { ...wireMember, [field]: value },
    ]);
  }
}
malformedRows.push(
  ['null row', null],
  ['array row', []],
  ['string row', 'private'],
);

describe('untrusted member pages', () => {
  it.each(malformedRows)(
    'rejects %s without leaking or repairing metadata',
    async (_label, row) => {
      fetcher.mockResolvedValue(page([row]));
      const error = await read().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'unexpected_response' });
      expect(String(error)).not.toContain('private');
    },
  );
  it.each([
    null,
    [],
    {},
    { next_cursor: null },
    { members: [] },
    { members: {}, next_cursor: null },
    { members: [wireMember], next_cursor: 1 },
    { members: [wireMember], next_cursor: 'bad' },
    { members: [wireMember], next_cursor: secondMembershipId },
    { members: [], next_cursor: membershipId },
    { members: [wireMember, wireMember], next_cursor: null },
    { members: [secondWireMember, wireMember], next_cursor: null },
    {
      members: Array.from({ length: 51 }, (_, index) => ({
        ...wireMember,
        membership_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      })),
      next_cursor: null,
    },
  ])(
    'rejects malformed envelope, page bounds, order or cursor agreement',
    async (body) => {
      fetcher.mockResolvedValue(Response.json(body));
      await expect(read()).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each([
    ['repeated anchor', [wireMember]],
    [
      'preceding anchor',
      [
        {
          ...wireMember,
          membership_id: '00000000-0000-4000-8000-000000001174',
        },
      ],
    ],
    ['anchor mixed with advancing row', [wireMember, secondWireMember]],
  ] as const)(
    'rejects continuation rows that repeat or precede the requested anchor: %s',
    async (_label, members) => {
      fetcher.mockResolvedValue(page(members));
      await expect(read(membershipId)).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it('rejects an unreadable JSON body safely', async () => {
    fetcher.mockResolvedValue(new Response('{'));
    await expect(read()).rejects.toMatchObject({ code: 'unexpected_response' });
  });
});

describe('safe read errors and explicit retry', () => {
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
    [500, 'service_unavailable'],
    [503, 'service_unavailable'],
    [201, 'unexpected_response'],
    [400, 'unexpected_response'],
    [409, 'unexpected_response'],
  ])(
    'maps status %s without disclosing upstream details or retrying',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json(
          { detail: 'private database credentials' },
          { status: status as number },
        ),
      );
      const error = await read().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code, message: expect.any(String) });
      expect(String(error)).not.toMatch(/private|credentials/);
      if (code === 'invalid_input')
        expect(String(error)).not.toMatch(/nombre/i);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('requires explicit restart for continuation 422', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 422 }));
    await expect(read(membershipId)).rejects.toMatchObject({
      code: 'invalid_cursor',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('maps transport rejection to safe network feedback without replay', async () => {
    fetcher.mockRejectedValue(new TypeError('private credentials'));
    const error = await read().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'network_error' });
    expect(String(error)).not.toContain('private credentials');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('member request lifetime', () => {
  it('keeps one deadline across delayed headers and body parsing', async () => {
    vi.useFakeTimers();
    const headers = deferred<Response>();
    const body = deferred<unknown>();
    const response = page();
    vi.spyOn(response, 'json').mockReturnValue(body.promise);
    fetcher.mockReturnValue(headers.promise);
    const outcome = read().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    headers.resolve(response);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ code: 'network_error' });
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    body.resolve({ members: [wireMember], next_cursor: null });
    await Promise.resolve();
  });
  it('does not dispatch without session or with a pre-aborted caller', async () => {
    clearActiveSession();
    await expect(read()).rejects.toMatchObject({ code: 'session_expired' });
    setActiveSession(session);
    const controller = new AbortController();
    controller.abort();
    await expect(read(null, controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['fetch', 'body'])(
    'bounds %s waiting with one 15-second deadline even if abort is ignored',
    async (stage) => {
      vi.useFakeTimers();
      const body = deferred<unknown>();
      const response = page();
      if (stage === 'fetch')
        fetcher.mockImplementation(() => new Promise<Response>(() => {}));
      else {
        vi.spyOn(response, 'json').mockReturnValue(body.promise);
        fetcher.mockResolvedValue(response);
      }
      const outcome = read().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await outcome).toMatchObject({ code: 'network_error' });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      body.resolve({ members: [wireMember], next_cursor: null });
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it.each(['fetch', 'body'])(
    'cancels waiting during %s and retires late results',
    async (stage) => {
      const controller = new AbortController();
      const pending = deferred<Response>();
      const body = deferred<unknown>();
      const response = page();
      if (stage === 'fetch') fetcher.mockReturnValue(pending.promise);
      else {
        vi.spyOn(response, 'json').mockReturnValue(body.promise);
        fetcher.mockResolvedValue(response);
      }
      const outcome = read(null, controller.signal).catch(
        (error: unknown) => error,
      );
      await Promise.resolve();
      controller.abort();
      expect(await outcome).toMatchObject({ code: 'cancelled' });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      pending.resolve(response);
      body.resolve({ members: [wireMember], next_cursor: null });
      await Promise.resolve();
    },
  );
  it('checks cancellation after body parsing', async () => {
    const controller = new AbortController();
    const response = page();
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      return { members: [wireMember], next_cursor: null };
    });
    fetcher.mockResolvedValue(response);
    await expect(read(null, controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
  });
  it.each(
    ['headers', 'body'].flatMap((stage) =>
      ['session', 'user', 'logout'].map((change) => [stage, change]),
    ),
  )(
    'rejects replaced logical identity after %s during %s',
    async (stage, change) => {
      const pending = deferred<Response>();
      const body = deferred<unknown>();
      const response = page();
      if (stage === 'headers') fetcher.mockReturnValue(pending.promise);
      else {
        vi.spyOn(response, 'json').mockReturnValue(body.promise);
        fetcher.mockResolvedValue(response);
      }
      const outcome = read().catch((error: unknown) => error);
      await Promise.resolve();
      if (change === 'logout') clearActiveSession();
      else
        setActiveSession({
          ...session,
          identity: {
            ...session.identity,
            ...(change === 'session'
              ? { sessionId: 'replacement' }
              : { userId: 'replacement' }),
          },
        });
      pending.resolve(response);
      body.resolve({ members: [wireMember], next_cursor: null });
      expect(await outcome).toMatchObject({ code: 'session_expired' });
    },
  );
  it('keeps active reads valid on same-session renewal and uses the current bearer next time', async () => {
    const pending = deferred<Response>();
    fetcher.mockReturnValueOnce(pending.promise).mockResolvedValue(page([]));
    const outcome = read();
    setActiveSession({ ...session, accessToken: 'renewed-role-test-access' });
    pending.resolve(page());
    expect(await outcome).toEqual({ members: [member], nextCursor: null });
    await read();
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-role-test-access');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('cleans up request deadlines and caller listeners after success and denial', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    fetcher
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    await read(null, controller.signal);
    await expect(read(null, controller.signal)).rejects.toMatchObject({
      code: 'forbidden',
    });
    const listeners = add.mock.calls.filter(([name]) => name === 'abort');
    expect(listeners.length).toBeGreaterThan(0);
    for (const [name, listener] of listeners)
      expect(
        remove.mock.calls.some(
          ([removedName, removedListener]) =>
            removedName === name && removedListener === listener,
        ),
      ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
