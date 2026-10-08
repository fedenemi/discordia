import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import type { ReplaceRolePermissionsInput } from './roles';
import {
  baseline,
  deferred,
  otherServerId,
  role,
  roleId,
  secondRoleId,
  serverId,
  session,
  wireRole,
  selectedDefault,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
const page = (roles: unknown[] = [wireRole], next_cursor: unknown = null) =>
  Response.json({ roles, next_cursor });
const created = () => Response.json(wireRole, { status: 201 });
const create = (abortSignal = signal()) =>
  client().create(serverId, { name: '  Study  TEAM  ' }, abortSignal);
const selectDefault = (abortSignal = signal()) =>
  client().selectDefault(serverId, { roleId: secondRoleId }, abortSignal);
const wireDefault = {
  ...wireRole,
  id: secondRoleId,
  hierarchy_position: 2,
  is_default: true,
};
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
afterEach(() => {
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Gateway role transport and projection', () => {
  it('sends exactly normalized name through Gateway and retains only public fields', async () => {
    fetcher.mockResolvedValue(
      Response.json({ ...wireRole, private_audit: 'private' }, { status: 201 }),
    );
    expect(await create()).toEqual(role);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/roles`,
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        body: JSON.stringify({ name: 'Study  TEAM' }),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer role-test-access',
          'Content-Type': 'application/json',
        },
        signal: expect.any(AbortSignal),
      }),
    );
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    const reserved: string[] = [];
    headers.forEach((_value, key) => {
      if (key.startsWith('x-discordia-')) reserved.push(key);
    });
    expect(reserved).toEqual([]);
    expect(fetcher.mock.calls[0][1]?.credentials).not.toBe('include');
  });
  it('reads exactly one bounded page with encoded scope/cursor and no metadata leak', async () => {
    fetcher.mockResolvedValue(page([{ ...wireRole, audit: 'secret' }], roleId));
    expect(await client().list(serverId, roleId, signal())).toEqual({
      roles: [role],
      nextCursor: roleId,
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${encodeURIComponent(serverId)}/roles?limit=50&cursor=${encodeURIComponent(roleId)}`,
    );
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('accepts an empty catalog, explicit administrator, empty grants, and safe integer edges', async () => {
    fetcher.mockResolvedValueOnce(page([])).mockResolvedValueOnce(
      page([
        {
          ...wireRole,
          permissions: ['administrator'],
          hierarchy_position: 0,
          version: Number.MAX_SAFE_INTEGER,
          is_default: true,
        },
        {
          ...wireRole,
          id: secondRoleId,
          permissions: [],
          hierarchy_position: Number.MAX_SAFE_INTEGER,
        },
      ]),
    );
    expect(await client().list(serverId, null, signal())).toEqual({
      roles: [],
      nextCursor: null,
    });
    expect((await client().list(serverId, null, signal())).roles).toMatchObject(
      [
        {
          permissions: ['administrator'],
          hierarchyPosition: 0,
          version: Number.MAX_SAFE_INTEGER,
          isDefault: true,
        },
        { permissions: [], hierarchyPosition: Number.MAX_SAFE_INTEGER },
      ],
    );
  });
  it('accepts all explicit allowlisted grants without expanding authority', async () => {
    const grants = [
      'administrator',
      'ban_members',
      'connect_voice',
      'create_invites',
      'manage_channels',
      'manage_messages',
      'manage_roles',
      'send_messages',
      'speak',
      'view_channels',
    ];
    fetcher.mockResolvedValue(page([{ ...wireRole, permissions: grants }]));
    expect(
      (await client().list(serverId, null, signal())).roles[0].permissions,
    ).toEqual(grants);
  });
  it('encodes untrusted cursor characters instead of appending query parameters', async () => {
    fetcher.mockResolvedValue(Response.json({}, { status: 422 }));
    await expect(
      client().list(serverId, 'bad&limit=100', signal()),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/roles?limit=50&cursor=bad%26limit%3D100`,
    );
  });
  it('encodes server scope as one URL segment', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(
      client().list('scope/with?query', null, signal()),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/servers/scope%2Fwith%3Fquery/roles?limit=50',
    );
  });
  it.each(['', '  ', '\nValid', 'Valid\u00a0', 'a'.repeat(101)])(
    'validates before dispatch (%j)',
    async (name) => {
      await expect(
        client().create(serverId, { name }, signal()),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

const invalidRows: [string, unknown][] = Object.keys(wireRole).flatMap<
  [string, unknown]
>((field) => {
  const missing: Record<string, unknown> = { ...wireRole };
  delete missing[field];
  return [
    [`missing ${field}`, missing],
    [`null ${field}`, { ...wireRole, [field]: null }],
    [`wrong type ${field}`, { ...wireRole, [field]: {} }],
  ];
});
invalidRows.push(
  ['array role', []],
  ['null role', null],
  [
    'noncanonical ID',
    { ...wireRole, id: roleId.toUpperCase().replace('2222', 'ABCD') },
  ],
  ['invalid ID', { ...wireRole, id: 'not-a-uuid' }],
  ['invalid server ID', { ...wireRole, server_id: 'not-a-uuid' }],
  ['cross-server', { ...wireRole, server_id: otherServerId }],
  ['unnormalized name', { ...wireRole, name: ' Role ' }],
  ['blank name', { ...wireRole, name: '' }],
  ['control name', { ...wireRole, name: 'Role\n' }],
  ['separator name', { ...wireRole, name: 'Role\u00a0' }],
  ['overlong name', { ...wireRole, name: '😀'.repeat(101) }],
  ['unknown grants', { ...wireRole, permissions: ['root'] }],
  ['duplicate grants', { ...wireRole, permissions: ['speak', 'speak'] }],
  ['unsorted grants', { ...wireRole, permissions: [...baseline].reverse() }],
  ['wrong grant type', { ...wireRole, permissions: [1] }],
  ['string marker', { ...wireRole, is_default: 'false' }],
);
for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
  invalidRows.push([
    `invalid position ${value}`,
    { ...wireRole, hierarchy_position: value },
  ]);
  invalidRows.push([
    `invalid version ${value}`,
    { ...wireRole, version: value },
  ]);
}
invalidRows.push(['zero version', { ...wireRole, version: 0 }]);

describe('untrusted role responses', () => {
  it.each(invalidRows)(
    'rejects %s on read and treats creation acknowledgement as uncertain',
    async (_label, row) => {
      fetcher
        .mockResolvedValueOnce(page([row]))
        .mockResolvedValueOnce(Response.json(row, { status: 201 }));
      await expect(
        client().list(serverId, null, signal()),
      ).rejects.toMatchObject({ code: 'unexpected_response' });
      await expect(create()).rejects.toMatchObject({
        code: 'creation_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );
  it.each(
    [
      { roles: [wireRole, wireRole], next_cursor: null },
      {
        roles: [{ ...wireRole, id: secondRoleId }, wireRole],
        next_cursor: null,
      },
      {
        roles: [
          { ...wireRole, hierarchy_position: 2 },
          { ...wireRole, id: secondRoleId, hierarchy_position: 1 },
        ],
        next_cursor: null,
      },
      {
        roles: Array.from({ length: 51 }, (_, index) => ({
          ...wireRole,
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          hierarchy_position: index,
        })),
        next_cursor: null,
      },
      { roles: [wireRole], next_cursor: secondRoleId },
      { roles: [], next_cursor: roleId },
      { roles: [wireRole], next_cursor: 1 },
      { roles: [wireRole] },
      { next_cursor: null },
      { roles: {}, next_cursor: null },
      null,
      [],
    ].map((body) => ({ body })),
  )(
    'rejects invalid page structure/order/continuation without repair',
    async ({ body }) => {
      fetcher.mockResolvedValue(Response.json(body));
      await expect(
        client().list(serverId, null, signal()),
      ).rejects.toMatchObject({ code: 'unexpected_response' });
    },
  );
  it('rejects unreadable JSON with safe read versus uncertain mutation outcomes', async () => {
    fetcher
      .mockResolvedValueOnce(new Response('{', { status: 200 }))
      .mockResolvedValueOnce(new Response('{', { status: 201 }));
    await expect(client().list(serverId, null, signal())).rejects.toMatchObject(
      { code: 'unexpected_response' },
    );
    await expect(create()).rejects.toMatchObject({
      code: 'creation_uncertain',
    });
  });
});

describe('safe status and non-idempotent command outcomes', () => {
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
  ])('maps definitive POST %s safely without replay', async (status, code) => {
    fetcher.mockResolvedValue(
      Response.json(
        { detail: 'private database credentials', code: 'secret' },
        { status: status as number },
      ),
    );
    const error = await create().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code, message: expect.any(String) });
    expect(String(error)).not.toMatch(/private|credentials|secret/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_input'],
    [429, 'service_unavailable'],
    [500, 'service_unavailable'],
    [503, 'service_unavailable'],
    [201, 'unexpected_response'],
  ])(
    'maps GET %s without disclosing upstream content',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json({ detail: 'private' }, { status: status as number }),
      );
      await expect(
        client().list(serverId, null, signal()),
      ).rejects.toMatchObject({ code });
    },
  );
  it('distinguishes an invalid cursor and does not automatically restart a read', async () => {
    fetcher.mockResolvedValue(
      Response.json({ detail: 'Invalid role list cursor' }, { status: 422 }),
    );
    await expect(
      client().list(serverId, roleId, signal()),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([200, 202, 204, 400, 409, 500, 502, 503, 504])(
    'treats unclassified POST %s as uncertain, including 409',
    async (status) => {
      fetcher.mockResolvedValue(new Response(null, { status }));
      const error = await create().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'creation_uncertain' });
      expect(String(error)).not.toMatch(/duplicate|duplicado|nombre.*existe/i);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('does not retry a rejected fetch and hides raw exception text', async () => {
    fetcher.mockRejectedValue(new TypeError('private credentials'));
    const error = await create().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'creation_uncertain' });
    expect(String(error)).not.toContain('private credentials');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(client().list(serverId, null, signal())).rejects.toMatchObject(
      { code: 'network_error' },
    );
  });
});

describe('request/session lifetime', () => {
  it('sends nothing without a local session or for pre-aborted work', async () => {
    clearActiveSession();
    await expect(create()).rejects.toMatchObject({ code: 'session_expired' });
    await expect(client().list(serverId, null, signal())).rejects.toMatchObject(
      { code: 'session_expired' },
    );
    setActiveSession(session);
    const controller = new AbortController();
    controller.abort();
    await expect(create(controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
    await expect(
      client().list(serverId, null, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['read', 'create'])(
    'bounds %s fetch waiting to 15 seconds',
    async (operation) => {
      vi.useFakeTimers();
      // Deliberately ignores abort: the deadline must bound the caller, too.
      fetcher.mockImplementation(() => new Promise<Response>(() => {}));
      const outcome = (
        operation === 'read'
          ? client().list(serverId, null, signal())
          : create()
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await outcome).toMatchObject({
        code: operation === 'read' ? 'network_error' : 'creation_uncertain',
      });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it.each(['read', 'create'])(
    'keeps the %s deadline active while parsing the body',
    async (operation) => {
      vi.useFakeTimers();
      const body = deferred<unknown>();
      const response = operation === 'read' ? page() : created();
      vi.spyOn(response, 'json').mockReturnValue(body.promise);
      fetcher.mockResolvedValue(response);
      const outcome = (
        operation === 'read'
          ? client().list(serverId, null, signal())
          : create()
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await outcome).toMatchObject({
        code: operation === 'read' ? 'network_error' : 'creation_uncertain',
      });
      body.resolve(
        operation === 'read'
          ? { roles: [wireRole], next_cursor: null }
          : wireRole,
      );
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it.each(['read', 'create'])(
    'aborts dispatched %s locally without assuming mutation rollback',
    async (operation) => {
      const controller = new AbortController();
      fetcher.mockImplementation(() => new Promise<Response>(() => {}));
      const outcome = (
        operation === 'read'
          ? client().list(serverId, null, controller.signal)
          : create(controller.signal)
      ).catch((error: unknown) => error);
      controller.abort();
      expect(await outcome).toMatchObject({
        code: operation === 'read' ? 'cancelled' : 'creation_uncertain',
      });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['read', 'create'])(
    'checks %s cancellation after response body parsing',
    async (operation) => {
      const controller = new AbortController();
      const response = operation === 'read' ? page() : created();
      vi.spyOn(response, 'json').mockImplementation(async () => {
        controller.abort();
        return operation === 'read'
          ? { roles: [wireRole], next_cursor: null }
          : wireRole;
      });
      fetcher.mockResolvedValue(response);
      const outcome =
        operation === 'read'
          ? client().list(serverId, null, controller.signal)
          : create(controller.signal);
      await expect(outcome).rejects.toMatchObject({
        code: operation === 'read' ? 'cancelled' : 'creation_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('cleans up caller abort listeners and timers after success and definitive failure', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    fetcher
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    await client().list(serverId, null, controller.signal);
    await expect(create(controller.signal)).rejects.toMatchObject({
      code: 'forbidden',
    });
    const listeners = add.mock.calls.filter(([name]) => name === 'abort');
    expect(listeners.length).toBeGreaterThan(0);
    for (const [name, listener] of listeners) {
      expect(
        remove.mock.calls.some(
          ([removedName, removedListener]) =>
            removedName === name && removedListener === listener,
        ),
      ).toBe(true);
    }
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['logout', 'new-session', 'new-user'])(
    'retires %s before or after JSON parsing',
    async (change) => {
      const replace = () => {
        if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'new-session'
                ? { sessionId: 'new-login' }
                : { userId: 'new-user' }),
            },
          });
      };
      for (const phase of ['response', 'body']) {
        for (const operation of ['read', 'create']) {
          setActiveSession(session);
          const response = operation === 'read' ? page() : created();
          if (phase === 'body')
            vi.spyOn(response, 'json').mockImplementation(async () => {
              replace();
              return operation === 'read'
                ? { roles: [wireRole], next_cursor: null }
                : wireRole;
            });
          fetcher.mockImplementationOnce(async () => {
            if (phase === 'response') replace();
            return response;
          });
          await expect(
            operation === 'read'
              ? client().list(serverId, null, signal())
              : create(),
          ).rejects.toMatchObject({ code: 'session_expired' });
        }
      }
    },
  );
  it('preserves logical-session results on token rotation and uses the new token next time', async () => {
    fetcher
      .mockImplementationOnce(async () => {
        setActiveSession({ ...session, accessToken: 'renewed-token' });
        return created();
      })
      .mockResolvedValueOnce(page());
    expect(await create()).toEqual(role);
    await client().list(serverId, null, signal());
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-token');
  });
});

describe('Gateway default-role selection', () => {
  it('sends one exact authenticated no-store PUT and projects authoritative public fields', async () => {
    fetcher.mockImplementation(async () =>
      Response.json({ ...wireDefault, internal: 'private' }),
    );
    expect(await selectDefault()).toEqual(selectedDefault);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.test/api/v1/servers/${serverId}/default-role`,
      expect.objectContaining({
        method: 'PUT',
        cache: 'no-store',
        body: JSON.stringify({ role_id: secondRoleId }),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer role-test-access',
          'Content-Type': 'application/json',
        },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetcher.mock.calls[0][1]?.credentials).not.toBe('include');
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    headers.forEach((_value, key) => expect(key).not.toMatch(/^x-discordia-/));
    // An explicit same-role selection is a fresh authorized command, not a local no-op.
    await selectDefault();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    '',
    'bad',
    ` ${secondRoleId}`,
    `${secondRoleId}\n`,
    `${secondRoleId}?role_id=other`,
    null,
    42,
  ])('rejects invalid role UUID %j before dispatch', async (roleId) => {
    await expect(
      client().selectDefault(serverId, { roleId: roleId as string }, signal()),
    ).rejects.toMatchObject({ code: 'invalid_selection' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { ...wireDefault, id: roleId },
    { ...wireDefault, server_id: otherServerId },
    { ...wireDefault, is_default: false },
    { ...wireDefault, is_default: undefined },
    { ...wireDefault, is_default: 'true' },
    { ...wireDefault, version: 0 },
    { ...wireDefault, version: Number.MAX_SAFE_INTEGER + 1 },
    { ...wireDefault, permissions: ['secret'] },
    { ...wireDefault, permissions: ['speak', 'speak'] },
    { ...wireDefault, name: '\nInvalid' },
    { role: wireDefault },
    null,
  ])('treats malformed or mismatched 200 as uncertain (%j)', async (body) => {
    fetcher.mockResolvedValue(Response.json(body));
    await expect(selectDefault()).rejects.toMatchObject({
      code: 'default_selection_uncertain',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [404, 'unavailable'],
    [422, 'invalid_selection'],
    [429, 'service_unavailable'],
  ])(
    'maps definitive PUT %s without leaking or replaying',
    async (status, code) => {
      fetcher.mockResolvedValue(
        Response.json(
          { detail: 'private credentials' },
          { status: status as number },
        ),
      );
      const error = await selectDefault().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code, message: expect.any(String) });
      expect(String(error)).not.toMatch(/private|credentials/);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it.each([201, 202, 204, 400, 409, 500, 502, 503, 504])(
    'does not replay unclassified PUT %s',
    async (status) => {
      fetcher.mockResolvedValue(new Response(null, { status }));
      await expect(selectDefault()).rejects.toMatchObject({
        code: 'default_selection_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it('hides rejected fetch and unreadable success body as uncertainty', async () => {
    fetcher.mockRejectedValueOnce(new TypeError('private credentials'));
    const error = await selectDefault().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'default_selection_uncertain' });
    expect(String(error)).not.toContain('private credentials');
    fetcher.mockResolvedValueOnce(new Response('not JSON', { status: 200 }));
    await expect(selectDefault()).rejects.toMatchObject({
      code: 'default_selection_uncertain',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends nothing without login or after pre-dispatch cancellation', async () => {
    clearActiveSession();
    await expect(selectDefault()).rejects.toMatchObject({
      code: 'session_expired',
    });
    setActiveSession(session);
    const controller = new AbortController();
    controller.abort();
    await expect(selectDefault(controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['fetch', 'body'])(
    'bounds PUT %s waiting with its 15-second deadline and cleans up',
    async (stage) => {
      vi.useFakeTimers();
      if (stage === 'fetch')
        fetcher.mockImplementation(() => new Promise<Response>(() => {}));
      else {
        const response = Response.json(wireDefault);
        vi.spyOn(response, 'json').mockReturnValue(new Promise(() => {}));
        fetcher.mockResolvedValue(response);
      }
      const outcome = selectDefault().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await outcome).toMatchObject({
        code: 'default_selection_uncertain',
      });
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('distinguishes cancellation after dispatch and ignores late success', async () => {
    const pending = deferred<Response>();
    const controller = new AbortController();
    fetcher.mockReturnValue(pending.promise);
    const outcome = selectDefault(controller.signal).catch(
      (error: unknown) => error,
    );
    controller.abort();
    expect(await outcome).toMatchObject({
      code: 'default_selection_uncertain',
    });
    pending.resolve(Response.json(wireDefault));
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(['logout', 'login', 'user'])(
    'rejects a PUT result after %s replacement',
    async (change) => {
      const pending = deferred<Response>();
      fetcher.mockReturnValue(pending.promise);
      const outcome = selectDefault().catch((error: unknown) => error);
      if (change === 'logout') clearActiveSession();
      else
        setActiveSession({
          ...session,
          identity: {
            ...session.identity,
            ...(change === 'login'
              ? { sessionId: 'replacement' }
              : { userId: 'replacement' }),
          },
        });
      pending.resolve(Response.json(wireDefault));
      expect(await outcome).toMatchObject({ code: 'session_expired' });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves a pending PUT through token renewal and uses the new token next time', async () => {
    const pending = deferred<Response>();
    fetcher.mockReturnValueOnce(pending.promise);
    const outcome = selectDefault();
    setActiveSession({ ...session, accessToken: 'renewed-role-test-access' });
    pending.resolve(Response.json(wireDefault));
    expect(await outcome).toEqual(selectedDefault);
    fetcher.mockResolvedValueOnce(Response.json(wireDefault));
    await selectDefault();
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-role-test-access');
  });
});
