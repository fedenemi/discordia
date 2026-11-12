import { afterEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { parseMemberRolePage } from './memberRolesGatewayParsing';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import { wireAssignments, membershipId } from './memberRoleTestFixtures';
import { serverId, session, wireRole } from './testFixtures';
import { ROLE_PERMISSION_VALUES } from './roles';

afterEach(clearActiveSession);
it('reads the current provider permission and makes it editable', async () => {
  setActiveSession(session);
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      roles: [{ ...wireRole, permissions: ['add_reactions'] }],
      access_version: '1',
      next_cursor: null,
    }),
  );
  const adapter = createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const page = await adapter.list(serverId, null, new AbortController().signal);
  expect(page.roles[0].permissions).toEqual(['add_reactions']);
  expect(ROLE_PERMISSION_VALUES).toContain('add_reactions');
});
it('reads current self permissions and rejects malformed and unknown grants', () => {
  const presentation = {
    ...wireAssignments.permission_presentation,
    explicit_grants: ['add_reactions'],
    eligibility: {
      ...wireAssignments.permission_presentation.eligibility,
      add_reactions: true,
    },
  };
  const parse = (permission_presentation: unknown) =>
    parseMemberRolePage(
      { ...wireAssignments, permission_presentation },
      serverId,
      membershipId,
    );
  expect(
    parse(presentation).permissionPresentation.eligibility.add_reactions,
  ).toBe(true);
  expect(() =>
    parse({
      ...presentation,
      eligibility: { ...presentation.eligibility, add_reactions: 'yes' },
    }),
  ).toThrow();
  expect(() =>
    parse({ ...presentation, explicit_grants: ['unknown_permission'] }),
  ).toThrow();
  expect(
    parse(wireAssignments.permission_presentation).permissionPresentation
      .eligibility.add_reactions,
  ).toBeUndefined();
});

it('reads all thirteen grants, including manage_emojis, in the editable permission catalog', async () => {
  const allRoleGrants = [
    'add_reactions',
    'administrator',
    'ban_members',
    'connect_voice',
    'create_invites',
    'manage_channels',
    'manage_emojis',
    'manage_messages',
    'manage_roles',
    'mention_everyone',
    'send_messages',
    'speak',
    'view_channels',
  ] as const;
  setActiveSession(session);
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      roles: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          server_id: serverId,
          name: 'Reaction role',
          permissions: [...allRoleGrants],
          hierarchy_position: 1,
          version: 1,
          is_default: false,
        },
      ],
      access_version: '1',
      next_cursor: null,
    }),
  );
  const adapter = createGatewayRolesAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const roles = await adapter.list(
    serverId,
    null,
    new AbortController().signal,
  );
  expect(roles.roles[0].permissions).toHaveLength(13);
  const member = parseMemberRolePage(
    {
      ...wireAssignments,
      permission_presentation: {
        ...wireAssignments.permission_presentation,
        explicit_grants: [...allRoleGrants],
        eligibility: {
          ...wireAssignments.permission_presentation.eligibility,
          add_reactions: false,
        },
      },
    },
    serverId,
    membershipId,
  );
  expect(member.permissionPresentation.explicitGrants).toHaveLength(13);
  expect(member.permissionPresentation.eligibility.add_reactions).toBe(false);
  expect([...ROLE_PERMISSION_VALUES].sort()).toEqual(allRoleGrants);
});

it.each(
  [
    ['unknown_permission'],
    ['add_reactions', 'unknown_permission'],
    ['add_reactions', 'add_reactions'],
    [null],
    [42],
    'add_reactions',
  ].map((permissions) => ({ permissions })),
)(
  'rejects unknown or malformed role permission lists $permissions',
  async ({ permissions }) => {
    setActiveSession(session);
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        roles: [{ ...wireRole, permissions }],
        access_version: '1',
        next_cursor: null,
      }),
    );
    const adapter = createGatewayRolesAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    await expect(
      adapter.list(serverId, null, new AbortController().signal),
    ).rejects.toBeDefined();
  },
);

it.each([null, 0, 'true', [], {}])(
  'rejects malformed add_reactions eligibility %j',
  (add_reactions) => {
    expect(() =>
      parseMemberRolePage(
        {
          ...wireAssignments,
          permission_presentation: {
            ...wireAssignments.permission_presentation,
            eligibility: {
              ...wireAssignments.permission_presentation.eligibility,
              add_reactions,
            },
          },
        },
        serverId,
        membershipId,
      ),
    ).toThrow();
  },
);
