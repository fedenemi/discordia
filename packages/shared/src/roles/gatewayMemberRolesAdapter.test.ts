import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import { RoleError } from './roles';
import {
  assignmentPage,
  change,
  cursor,
  memberPage,
  membershipId,
  otherMembershipId,
  presentation,
  renewedSession,
  targetUserId,
  wireAssignments,
  wireChange,
  wireMembers,
  wirePresentation,
} from './memberRoleTestFixtures';
import {
  deferred,
  otherServerId,
  roleId,
  secondRoleId,
  serverId,
  session,
} from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
type Operation = 'members' | 'assignments' | 'assign' | 'remove';
function call(
  operation: Operation,
  continuation: string | null = null,
  abortSignal = signal(),
) {
  const api = client();
  if (operation === 'members')
    return api.listMembers(serverId, continuation, abortSignal);
  if (operation === 'assignments')
    return api.readMemberRoles(
      serverId,
      membershipId,
      continuation,
      abortSignal,
    );
  if (operation === 'assign')
    return api.assignRole(serverId, membershipId, roleId, abortSignal);
  return api.removeRole(serverId, membershipId, roleId, abortSignal);
}
const bodyFor = (operation: Operation) =>
  operation === 'members'
    ? wireMembers
    : operation === 'assignments'
      ? wireAssignments
      : { ...wireChange, assigned: operation === 'assign' };
const operations = ['members', 'assignments', 'assign', 'remove'] as const;
beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Gateway member role operations', () => {
  it.each(operations)(
    'sends one authenticated, bounded, bodyless %s operation only to Gateway',
    async (operation) => {
      fetcher.mockResolvedValue(Response.json(bodyFor(operation)));
      const result = await call(operation, cursor);
      const read = operation === 'members' || operation === 'assignments';
      const suffix =
        operation === 'members'
          ? '/members'
          : `/members/${membershipId}/roles${read ? '' : `/${roleId}`}`;
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(
        `https://gateway.test/api/v1/servers/${serverId}${suffix}${read ? `?limit=50&cursor=${encodeURIComponent(cursor)}` : ''}`,
        expect.objectContaining({
          method: read ? 'GET' : operation === 'assign' ? 'PUT' : 'DELETE',
          cache: 'no-store',
          signal: expect.any(AbortSignal),
        }),
      );
      const init = fetcher.mock.calls[0][1];
      expect(init?.body).toBeUndefined();
      const sentHeaders: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        sentHeaders[name] = value;
      });
      expect(sentHeaders).toEqual({
        accept: 'application/json',
        authorization: `Bearer ${session.accessToken}`,
      });
      expect(init?.credentials).not.toBe('include');
      expect(result).toEqual(
        operation === 'members'
          ? memberPage
          : operation === 'assignments'
            ? assignmentPage
            : { ...change, assigned: operation === 'assign' },
      );
    },
  );
  it('URL-encodes caller path components without treating them as identity headers', async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(
      client().assignRole('server/foreign?', 'member/+?', 'role/#?', signal()),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/servers/server%2Fforeign%3F/members/member%2F%2B%3F/roles/role%2F%23%3F',
    );
  });
  it('projects only approved top-level and nested fields', async () => {
    fetcher
      .mockResolvedValueOnce(
        Response.json({
          ...wireMembers,
          profiles: ['private'],
          members: [{ ...wireMembers.members[0], email: 'private' }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...wireAssignments,
          audit: 'private',
          permission_presentation: {
            ...wirePresentation,
            reason: 'private',
            eligibility: { ...wirePresentation.eligibility, audit: 'private' },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...wireChange, actor_id: 'private' }),
      );
    expect(await call('members')).toEqual(memberPage);
    expect(await call('assignments')).toEqual(assignmentPage);
    expect(await call('assign')).toEqual(change);
  });
  it.each(['1', '9007199254740993', '9223372036854775807'])(
    'retains read access_version %s exactly',
    async (access_version) => {
      fetcher
        .mockResolvedValueOnce(
          Response.json({ ...wireMembers, access_version }),
        )
        .mockResolvedValueOnce(
          Response.json({ ...wireAssignments, access_version }),
        );
      expect(await call('members')).toMatchObject({
        accessVersion: access_version,
      });
      expect(await call('assignments')).toMatchObject({
        accessVersion: access_version,
      });
    },
  );
  it.each([
    0,
    1,
    null,
    '',
    '0',
    '01',
    '+1',
    '-1',
    '1.0',
    '1e2',
    ' 1',
    '1 ',
    '١',
    '9223372036854775808',
    '99999999999999999999',
  ])('rejects noncanonical read revision %s', async (access_version) => {
    for (const operation of ['members', 'assignments'] as const) {
      fetcher.mockResolvedValueOnce(
        Response.json({ ...bodyFor(operation), access_version }),
      );
      await expect(call(operation)).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    }
  });
  it('accepts safe acknowledgement counters and rejects rounded numeric successes as uncertain', async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({ ...wireChange, access_version: Number.MAX_SAFE_INTEGER }),
    );
    expect(await call('assign')).toMatchObject({
      accessVersion: '9007199254740991',
    });
    for (const access_version of [
      JSON.parse('9007199254740993'),
      JSON.parse('9223372036854775807'),
      '2',
      0,
      -1,
      1.2,
      null,
    ]) {
      fetcher.mockResolvedValueOnce(
        Response.json({ ...wireChange, access_version }),
      );
      await expect(call('assign')).rejects.toMatchObject({
        code: 'assignment_uncertain',
      });
    }
  });
  it('preserves owner, administrator and mute observations without synthesizing grants or eligibility', async () => {
    const observation = {
      ...wirePresentation,
      explicit_grants: ['administrator'],
      is_owner: true,
      is_administrator: true,
      eligibility: {
        ...wirePresentation.eligibility,
        send_messages: false,
        speak: false,
      },
      restricted_permissions: ['send_messages', 'speak'],
      mute_expires_at: '2026-10-08T12:01:00+00:00',
    };
    fetcher.mockResolvedValue(
      Response.json({
        ...wireAssignments,
        assigned_role_ids: [],
        permission_presentation: observation,
      }),
    );
    expect(await call('assignments')).toEqual({
      ...assignmentPage,
      assignedRoleIds: [],
      permissionPresentation: {
        ...presentation,
        explicitGrants: ['administrator'],
        isOwner: true,
        isAdministrator: true,
        eligibility: observation.eligibility,
        restrictedPermissions: ['send_messages', 'speak'],
        muteExpiresAt: observation.mute_expires_at,
      },
    });
  });
  it('preserves discovery order rather than sorting by UUID or fabricating joined_at', async () => {
    const members = [
      { membership_id: otherMembershipId, user_id: session.identity.userId },
      ...wireMembers.members,
    ];
    fetcher.mockResolvedValue(Response.json({ ...wireMembers, members }));
    expect(await call('members')).toMatchObject({
      members: [
        { membershipId: otherMembershipId, userId: session.identity.userId },
        memberPage.members[0],
      ],
    });
  });
});

describe('member response validation', () => {
  it.each(Object.keys(wireChange))(
    'requires mutation acknowledgement field %s',
    async (key) => {
      for (const operation of ['assign', 'remove'] as const) {
        const body: Record<string, unknown> = { ...bodyFor(operation) };
        delete body[key];
        fetcher.mockResolvedValueOnce(Response.json(body));
        await expect(call(operation)).rejects.toMatchObject({
          code: 'assignment_uncertain',
        });
      }
    },
  );
  const malformedAssignments: [string, Record<string, unknown>][] = [
    ['wrong server', { server_id: otherServerId }],
    ['wrong member', { membership_id: otherMembershipId }],
    ['invalid user', { user_id: 'bad' }],
    ['uppercase UUID', { user_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }],
    ['missing roles', { assigned_role_ids: undefined }],
    ['unordered roles', { assigned_role_ids: [secondRoleId, roleId] }],
    ['duplicate roles', { assigned_role_ids: [roleId, roleId] }],
    ['invalid role', { assigned_role_ids: ['bad'] }],
    [
      'overlong page',
      {
        assigned_role_ids: Array.from(
          { length: 51 },
          (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        ),
      },
    ],
    ['missing presentation', { permission_presentation: undefined }],
    ['missing cursor', { next_cursor: undefined }],
    ['empty cursor', { next_cursor: '' }],
    ['long cursor', { next_cursor: 'x'.repeat(513) }],
    ['numeric cursor', { next_cursor: 5 }],
  ];
  it.each(malformedAssignments)('rejects %s', async (_name, patch) => {
    fetcher.mockResolvedValue(Response.json({ ...wireAssignments, ...patch }));
    await expect(call('assignments')).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });
  it.each(Object.keys(wireAssignments))(
    'requires selected-member field %s',
    async (key) => {
      const body: Record<string, unknown> = { ...wireAssignments };
      delete body[key];
      fetcher.mockResolvedValue(Response.json(body));
      await expect(call('assignments')).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each(Object.keys(wireMembers))(
    'requires discovery field %s',
    async (key) => {
      const body: Record<string, unknown> = { ...wireMembers };
      delete body[key];
      fetcher.mockResolvedValue(Response.json(body));
      await expect(call('members')).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each([
    { members: null },
    { server_id: otherServerId },
    { members: [{ user_id: targetUserId }] },
    { members: [{ membership_id: membershipId, user_id: 'bad' }] },
    { members: [...wireMembers.members, ...wireMembers.members] },
    {
      members: [
        ...wireMembers.members,
        { membership_id: otherMembershipId, user_id: targetUserId },
      ],
    },
    {
      members: Array.from({ length: 51 }, (_, i) => ({
        membership_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        user_id: `00000000-0000-4000-8001-${String(i).padStart(12, '0')}`,
      })),
    },
  ])('rejects malformed discovery data %#', async (patch) => {
    fetcher.mockResolvedValue(Response.json({ ...wireMembers, ...patch }));
    await expect(call('members')).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });
  const malformedPresentation: Record<string, unknown>[] = [
    { scope: 'channel' },
    { is_owner: 1 },
    { is_administrator: 'true' },
    { explicit_grants: ['unknown'] },
    { explicit_grants: ['speak', 'send_messages'] },
    { explicit_grants: ['speak', 'speak'] },
    { restricted_permissions: ['view_channels'] },
    { restricted_permissions: ['speak', 'send_messages'] },
    { restricted_permissions: ['speak', 'speak'] },
    { evaluated_at: null },
    { evaluated_at: 'not-a-date' },
    { evaluated_at: '2026-02-30T00:00:00Z' },
    { evaluated_at: '2026-10-08T00:00:00' },
    { evaluated_at: '2026-10-08T00:00:00-03:00' },
    { mute_expires_at: 'invalid' },
    { mute_expires_at: '2026-10-08T00:00:00+01:00' },
  ];
  it.each(malformedPresentation)(
    'rejects malformed presentation %#',
    async (patch) => {
      fetcher.mockResolvedValue(
        Response.json({
          ...wireAssignments,
          permission_presentation: { ...wirePresentation, ...patch },
        }),
      );
      await expect(call('assignments')).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each(Object.keys(wirePresentation))(
    'requires presentation field %s',
    async (key) => {
      const observation: Record<string, unknown> = { ...wirePresentation };
      delete observation[key];
      fetcher.mockResolvedValue(
        Response.json({
          ...wireAssignments,
          permission_presentation: observation,
        }),
      );
      await expect(call('assignments')).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each(Object.keys(wirePresentation.eligibility))(
    'requires strict boolean eligibility for %s',
    async (key) => {
      for (const value of [undefined, 0, 1, 'false', null]) {
        fetcher.mockResolvedValueOnce(
          Response.json({
            ...wireAssignments,
            permission_presentation: {
              ...wirePresentation,
              eligibility: { ...wirePresentation.eligibility, [key]: value },
            },
          }),
        );
        await expect(call('assignments')).rejects.toMatchObject({
          code: 'unexpected_response',
        });
      }
    },
  );
  it.each([
    { server_id: otherServerId },
    { membership_id: otherMembershipId },
    { role_id: secondRoleId },
    { assigned: false },
    { assigned: 'true' },
  ])('rejects mismatching grant acknowledgement %#', async (patch) => {
    fetcher.mockResolvedValue(Response.json({ ...wireChange, ...patch }));
    await expect(call('assign')).rejects.toMatchObject({
      code: 'assignment_uncertain',
    });
  });
  it('requires remove acknowledgement to report assigned=false', async () => {
    fetcher.mockResolvedValue(Response.json(wireChange));
    await expect(call('remove')).rejects.toMatchObject({
      code: 'assignment_uncertain',
    });
  });
  it('accepts a 512-character opaque cursor and empty terminal assignments', async () => {
    fetcher
      .mockResolvedValueOnce(
        Response.json({ ...wireAssignments, next_cursor: 'x'.repeat(512) }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...wireAssignments, assigned_role_ids: [] }),
      );
    expect(await call('assignments')).toMatchObject({
      nextCursor: 'x'.repeat(512),
    });
    expect(await call('assignments')).toMatchObject({
      assignedRoleIds: [],
      nextCursor: null,
    });
  });
});

describe('safe member failures and request lifetime', () => {
  it.each(operations)(
    'times out a pending %s fetch and never replays it',
    async (operation) => {
      vi.useFakeTimers();
      const pending = deferred<Response>();
      fetcher.mockReturnValueOnce(pending.promise);
      const request = call(operation);
      const rejection = expect(request).rejects.toMatchObject({
        code:
          operation === 'members' || operation === 'assignments'
            ? 'network_error'
            : 'assignment_uncertain',
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await rejection;
      pending.resolve(Response.json(bodyFor(operation)));
      await Promise.resolve();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each(operations)(
    'maps definitive %s statuses safely without replay',
    async (operation) => {
      for (const [status, code] of [
        [401, 'session_expired'],
        [403, 'forbidden'],
        [404, 'unavailable'],
        [422, 'invalid_input'],
        [429, 'service_unavailable'],
      ] as const) {
        fetcher.mockResolvedValueOnce(
          Response.json({ detail: 'private upstream detail' }, { status }),
        );
        await expect(call(operation)).rejects.toMatchObject({
          code,
          message: new RoleError(code).message,
        });
      }
      expect(fetcher).toHaveBeenCalledTimes(5);
    },
  );
  it.each(['members', 'assignments'] as const)(
    'maps %s continuation, conflict, upstream and malformed failures',
    async (operation) => {
      for (const [status, code] of [
        [409, 'version_conflict'],
        [422, 'invalid_cursor'],
        [500, 'service_unavailable'],
        [503, 'service_unavailable'],
        [201, 'unexpected_response'],
      ] as const) {
        fetcher.mockResolvedValueOnce(new Response(null, { status }));
        await expect(call(operation, cursor)).rejects.toMatchObject({ code });
      }
      fetcher.mockRejectedValueOnce(new Error('private network error'));
      await expect(call(operation)).rejects.toMatchObject({
        code: 'network_error',
      });
      fetcher.mockResolvedValueOnce(new Response('not JSON'));
      await expect(call(operation)).rejects.toMatchObject({
        code: 'unexpected_response',
      });
    },
  );
  it.each(['assign', 'remove'] as const)(
    'keeps unclassified %s dispatch outcomes uncertain',
    async (operation) => {
      for (const status of [201, 204, 409, 500, 502, 503, 504]) {
        fetcher.mockResolvedValueOnce(new Response(null, { status }));
        await expect(call(operation)).rejects.toMatchObject({
          code: 'assignment_uncertain',
        });
      }
      fetcher.mockRejectedValueOnce(new Error('private network error'));
      await expect(call(operation)).rejects.toMatchObject({
        code: 'assignment_uncertain',
      });
      fetcher.mockResolvedValueOnce(new Response('not JSON'));
      await expect(call(operation)).rejects.toMatchObject({
        code: 'assignment_uncertain',
      });
      expect(fetcher).toHaveBeenCalledTimes(9);
    },
  );
  it.each(operations)(
    'does not dispatch %s without a session or after caller cancellation',
    async (operation) => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        call(operation, null, controller.signal),
      ).rejects.toMatchObject({ code: 'cancelled' });
      clearActiveSession();
      await expect(call(operation)).rejects.toMatchObject({
        code: 'session_expired',
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it.each(operations)(
    'stops waiting for %s after dispatch when fetch ignores AbortSignal',
    async (operation) => {
      const pending = deferred<Response>();
      fetcher.mockReturnValue(pending.promise);
      const controller = new AbortController();
      const request = call(operation, null, controller.signal);
      const rejection = expect(request).rejects.toMatchObject({
        code:
          operation === 'members' || operation === 'assignments'
            ? 'cancelled'
            : 'assignment_uncertain',
      });
      controller.abort();
      await rejection;
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      pending.resolve(Response.json(bodyFor(operation)));
      await Promise.resolve();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each(operations)(
    'covers the whole %s fetch/body request with the 15-second deadline',
    async (operation) => {
      vi.useFakeTimers();
      const pending = deferred<unknown>();
      fetcher.mockResolvedValue({
        status: 200,
        json: () => pending.promise,
      } as Response);
      const request = call(operation);
      const rejection = expect(request).rejects.toMatchObject({
        code:
          operation === 'members' || operation === 'assignments'
            ? 'network_error'
            : 'assignment_uncertain',
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await rejection;
      pending.resolve(bodyFor(operation));
      await Promise.resolve();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each(operations)(
    'retires %s results from replaced logical sessions, including late bodies',
    async (operation) => {
      const pending = deferred<unknown>();
      fetcher.mockResolvedValue({
        status: 200,
        json: () => pending.promise,
      } as Response);
      const request = call(operation);
      await Promise.resolve();
      await Promise.resolve();
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: otherMembershipId },
      });
      pending.resolve(bodyFor(operation));
      await expect(request).rejects.toMatchObject({ code: 'session_expired' });
    },
  );
  it('accepts renewal within a logical session and uses the current token on the next request', async () => {
    const pending = deferred<Response>();
    fetcher.mockReturnValueOnce(pending.promise);
    const request = call('assignments');
    setActiveSession(renewedSession);
    pending.resolve(Response.json(wireAssignments));
    expect(await request).toEqual(assignmentPage);
    fetcher.mockResolvedValueOnce(Response.json(wireAssignments));
    await call('assignments');
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('authorization'),
    ).toBe(`Bearer ${renewedSession.accessToken}`);
  });
});
