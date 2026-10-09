import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import type { ReplaceRolePermissionsInput } from './roles';
import {
  baseline,
  otherServerId,
  role,
  roleId,
  secondRoleId,
  serverId,
  session,
  wireRole,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const replacement: ReplaceRolePermissionsInput = {
  permissions: ['manage_messages', 'view_channels'],
  version: 7,
};
const replacedWireRole = {
  ...wireRole,
  permissions: replacement.permissions,
  version: 8,
};
const replace = (abortSignal = signal(), input = replacement) =>
  client().replacePermissions(serverId, roleId, input, abortSignal);

beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});

afterEach(() => {
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('versioned complete replacement transport', () => {
  it('sends one authenticated no-store PUT with exactly normalized grants and observed version', async () => {
    fetcher.mockResolvedValue(
      Response.json({ ...replacedWireRole, private_audit: 'private' }),
    );
    const permissions = Object.freeze([
      'view_channels',
      'manage_messages',
      'view_channels',
    ] as const);
    expect(await replace(signal(), { permissions, version: 7 })).toEqual({
      ...role,
      ...replacement,
      version: 8,
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/roles/${roleId}/permissions`,
      expect.objectContaining({
        method: 'PUT',
        cache: 'no-store',
        body: JSON.stringify(replacement),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer role-test-access',
          'Content-Type': 'application/json',
        },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetcher.mock.calls[0][1]?.credentials).not.toBe('include');
    expect(permissions).toEqual([
      'view_channels',
      'manage_messages',
      'view_channels',
    ]);
  });
  it('encodes both resource segments and accepts no trusted headers', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(
      client().replacePermissions(
        'server/with?query',
        'role/#scope',
        replacement,
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/servers/server%2Fwith%3Fquery/roles/role%2F%23scope/permissions',
    );
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    headers.forEach((_value, key) =>
      expect(key.startsWith('x-discordia-')).toBe(false),
    );
  });
  it.each([{ permissions: [] }, { permissions: baseline }])(
    'dispatches empty and identical complete sets without local version increments (%j)',
    async ({ permissions }) => {
      fetcher.mockResolvedValue(
        Response.json({ ...wireRole, permissions, version: 7 }),
      );
      const updated = await replace(signal(), { permissions, version: 7 });
      expect(updated.permissions).toEqual(permissions);
      expect(updated.version).toBe(7);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    null,
    {},
    { permissions: 'speak', version: 7 },
    { permissions: ['private'], version: 7 },
    { permissions: [], version: '7' },
    { permissions: [], version: 0 },
    { permissions: [], version: 1.5 },
    { permissions: [], version: Number.MAX_SAFE_INTEGER + 1 },
  ])(
    'rejects invalid runtime replacement before dispatch (%j)',
    async (input) => {
      await expect(
        replace(signal(), input as ReplaceRolePermissionsInput),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['other role', { ...replacedWireRole, id: secondRoleId }],
    ['other server', { ...replacedWireRole, server_id: otherServerId }],
    [
      'different complete grants',
      { ...replacedWireRole, permissions: ['view_channels'] },
    ],
    ['unknown grants', { ...replacedWireRole, permissions: ['private'] }],
    [
      'duplicate grants',
      { ...replacedWireRole, permissions: ['view_channels', 'view_channels'] },
    ],
    [
      'unsorted grants',
      {
        ...replacedWireRole,
        permissions: ['view_channels', 'manage_messages'],
      },
    ],
    ['regressed revision', { ...replacedWireRole, version: 6 }],
    [
      'unsafe revision',
      { ...replacedWireRole, version: Number.MAX_SAFE_INTEGER + 1 },
    ],
    ['coerced revision', { ...replacedWireRole, version: '8' }],
    ['fractional revision', { ...replacedWireRole, version: 8.5 }],
    ['envelope', { role: replacedWireRole }],
    ['missing public field', { ...replacedWireRole, is_default: undefined }],
    ['null', null],
    ['array', []],
  ])(
    'treats malformed/unconfirmed 200 %s as update uncertainty',
    async (_label, body) => {
      fetcher.mockResolvedValue(Response.json(body));
      await expect(replace()).rejects.toMatchObject({
        code: 'update_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('treats unreadable success JSON as uncertain without leaking exceptions', async () => {
    fetcher.mockResolvedValue(new Response('{private', { status: 200 }));
    const error = await replace().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'update_uncertain' });
    expect(String(error)).not.toContain('private');
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
  ])(
    'maps definitive PUT %s safely without session refresh or retries',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json(
          { detail: 'private upstream credentials' },
          { status: status as number },
        ),
      );
      const error = await replace().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code });
      expect(String(error)).not.toMatch(/private|credentials/);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    ['Role version conflict', 'version_conflict'],
    [
      'Cannot remove your own administrator permission',
      'own_administrator_removal',
    ],
    ['Role version conflict ', 'conflict'],
    ['private details', 'conflict'],
    [null, 'conflict'],
    [{ message: 'Role version conflict' }, 'conflict'],
  ])(
    'recognizes only exact published 409 selector %j',
    async (detail, code) => {
      fetcher.mockResolvedValue(Response.json({ detail }, { status: 409 }));
      const error = await replace().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code });
      expect(String(error)).not.toMatch(
        /Role version conflict|Cannot remove|private details/,
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('uses generic safe conflict for malformed 409 JSON', async () => {
    fetcher.mockResolvedValue(new Response('{private', { status: 409 }));
    await expect(replace()).rejects.toMatchObject({ code: 'conflict' });
  });
  it.each([201, 202, 204, 400, 500, 502, 503, 504])(
    'does not replay an unclassified PUT %s',
    async (status) => {
      fetcher.mockResolvedValue(new Response(null, { status }));
      await expect(replace()).rejects.toMatchObject({
        code: 'update_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('distinguishes cancellation before and after dispatch and cleans listeners', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(replace(controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(fetcher).not.toHaveBeenCalled();
    const active = new AbortController();
    const add = vi.spyOn(active.signal, 'addEventListener');
    const remove = vi.spyOn(active.signal, 'removeEventListener');
    fetcher.mockImplementation(() => new Promise<Response>(() => {}));
    const outcome = replace(active.signal).catch((error: unknown) => error);
    active.abort();
    expect(await outcome).toMatchObject({ code: 'update_uncertain' });
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    for (const [name, listener] of add.mock.calls.filter(
      ([name]) => name === 'abort',
    )) {
      expect(remove).toHaveBeenCalledWith(name, listener);
    }
  });
  it.each(['fetch', 'success body', 'conflict body'])(
    'bounds PUT %s waiting under the same 15-second deadline',
    async (phase) => {
      vi.useFakeTimers();
      if (phase === 'fetch')
        fetcher.mockImplementation(() => new Promise<Response>(() => {}));
      else {
        const response = Response.json(
          phase === 'success body'
            ? replacedWireRole
            : { detail: 'Role version conflict' },
          { status: phase === 'success body' ? 200 : 409 },
        );
        vi.spyOn(response, 'json').mockImplementation(
          () => new Promise<unknown>(() => {}),
        );
        fetcher.mockResolvedValue(response);
      }
      const outcome = replace().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toMatchObject({
        code: phase === 'conflict body' ? 'conflict' : 'update_uncertain',
      });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it('checks cancellation at the body boundary', async () => {
    const controller = new AbortController();
    const response = Response.json(replacedWireRole);
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      return replacedWireRole;
    });
    fetcher.mockResolvedValue(response);
    await expect(replace(controller.signal)).rejects.toMatchObject({
      code: 'update_uncertain',
    });
  });
  it('cleans timers/listeners after success and definitive refusal', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    fetcher
      .mockResolvedValueOnce(Response.json(replacedWireRole))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    await replace(controller.signal);
    await expect(replace(controller.signal)).rejects.toMatchObject({
      code: 'forbidden',
    });
    for (const [name, listener] of add.mock.calls.filter(
      ([name]) => name === 'abort',
    ))
      expect(remove).toHaveBeenCalledWith(name, listener);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('hides a raw network exception and never retries', async () => {
    fetcher.mockRejectedValue(new TypeError('private credential URL'));
    const error = await replace().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'update_uncertain' });
    expect(String(error)).not.toContain('private credential URL');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('dispatches nothing without an active session', async () => {
    clearActiveSession();
    await expect(replace()).rejects.toMatchObject({ code: 'session_expired' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['logout', 'login', 'user'])(
    'retires PUT on %s during fetch and body parsing',
    async (change) => {
      const retire = () =>
        change === 'logout'
          ? clearActiveSession()
          : setActiveSession({
              ...session,
              identity: {
                ...session.identity,
                ...(change === 'login'
                  ? { sessionId: 'another-login' }
                  : { userId: 'another-user' }),
              },
            });
      for (const phase of ['fetch', 'body']) {
        setActiveSession(session);
        const response = Response.json(replacedWireRole);
        if (phase === 'body')
          vi.spyOn(response, 'json').mockImplementation(async () => {
            retire();
            return replacedWireRole;
          });
        fetcher.mockImplementationOnce(async () => {
          if (phase === 'fetch') retire();
          return response;
        });
        await expect(replace()).rejects.toMatchObject({
          code: 'session_expired',
        });
      }
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );
  it('accepts same-login token renewal and reads the latest token for each action', async () => {
    fetcher
      .mockImplementationOnce(async () => {
        setActiveSession({ ...session, accessToken: 'renewed-edit-token' });
        return Response.json(replacedWireRole);
      })
      .mockResolvedValueOnce(Response.json(replacedWireRole));
    expect((await replace()).version).toBe(8);
    await replace(signal(), { ...replacement, version: 8 });
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-edit-token');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
