import { expect, it } from 'vitest';
import { setActiveSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import type { MemberRolesAdapter } from './memberRoles';
import type { RolesAdapter, ServerRole } from './roles';
import { baseline } from './testFixtures';

/** Member acceptance shares the driver's authenticated fixture and runs at
 * explicit positions in the catalog suite, before its final session revocation.
 * Keeping these cases together separates member observations and pair changes
 * from catalog/default/edit/delete acceptance without creating another stack.
 */
export type MemberRoleGatewayContext = {
  adapter: RolesAdapter & MemberRolesAdapter;
  server: string;
  defaultId: string;
  gateway: URL;
  publicFetch: typeof fetch;
  requests: readonly { status: number }[];
  owner(): AuthenticatedSession;
  member(): AuthenticatedSession;
  outsider(): AuthenticatedSession;
  created(): ServerRole;
  duplicate(): ServerRole;
};

const zeroMember = '00000000-0000-4000-8000-000000001180';
const pagedMember = '00000000-0000-4000-8000-000000001181';
const retiredMember = '00000000-0000-4000-8000-000000001182';
const replacementMember = '00000000-0000-4000-8000-000000001183';
const ordinaryMember = '00000000-0000-4000-8000-000000001175';
const signal = () => new AbortController().signal;

export function registerMemberRoleReadAndPairCases(
  context: MemberRoleGatewayContext,
) {
  const { adapter, server, gateway, publicFetch, requests } = context;
  it('discovers current incarnation references across bounded pages including zero-role members', async () => {
    setActiveSession(context.owner());
    const first = await adapter.listMembers(server, null, signal());
    expect(first.members).toHaveLength(50);
    expect(first.nextCursor).toBeTypeOf('string');
    const last = await adapter.listMembers(server, first.nextCursor, signal());
    expect(last.nextCursor).toBeNull();
    expect(last.accessVersion).toBe(first.accessVersion);
    const members = [...first.members, ...last.members];
    expect(members).toHaveLength(57);
    expect(new Set(members.map((ref) => ref.membershipId)).size).toBe(57);
    expect(members.map((ref) => ref.membershipId)).toContain(zeroMember);
    expect(members.map((ref) => ref.membershipId)).toContain(replacementMember);
    expect(members.map((ref) => ref.membershipId)).not.toContain(retiredMember);
    expect(
      members.every(
        (ref) => Object.keys(ref).sort().join(',') === 'membershipId,userId',
      ),
    ).toBe(true);
    const zero = await adapter.readMemberRoles(
      server,
      zeroMember,
      null,
      signal(),
    );
    expect(zero.assignedRoleIds).toEqual([]);
    expect(zero.nextCursor).toBeNull();
    expect(zero.permissionPresentation).toMatchObject({
      scope: 'server',
      explicitGrants: [],
      isOwner: false,
      isAdministrator: false,
      restrictedPermissions: [],
      muteExpiresAt: null,
    });
    const eligibility = Object.values(zero.permissionPresentation.eligibility);
    expect(eligibility.length).toBeGreaterThan(0);
    expect(eligibility.every((allowed) => allowed === false)).toBe(true);
  });

  it('grants and removes checked pairs, retains overlap until the final source, and reloads authoritative observations', async () => {
    setActiveSession(context.owner());
    const before = await adapter.readMemberRoles(
      server,
      zeroMember,
      null,
      signal(),
    );
    const granted = await adapter.assignRole(
      server,
      zeroMember,
      context.created().id,
      signal(),
    );
    expect(granted).toMatchObject({
      serverId: server,
      membershipId: zeroMember,
      roleId: context.created().id,
      assigned: true,
    });
    expect(BigInt(granted.accessVersion)).toBe(
      BigInt(before.accessVersion) + 1n,
    );
    const duplicateGrant = await adapter.assignRole(
      server,
      zeroMember,
      context.created().id,
      signal(),
    );
    expect(duplicateGrant).toEqual(granted);
    const firstRead = await adapter.readMemberRoles(
      server,
      zeroMember,
      null,
      signal(),
    );
    expect(firstRead.assignedRoleIds).toEqual([context.created().id]);
    expect(firstRead.permissionPresentation.explicitGrants).toEqual(baseline);
    await adapter.assignRole(
      server,
      zeroMember,
      context.duplicate().id,
      signal(),
    );
    const removed = await adapter.removeRole(
      server,
      zeroMember,
      context.created().id,
      signal(),
    );
    expect(removed.assigned).toBe(false);
    expect(
      await adapter.removeRole(
        server,
        zeroMember,
        context.created().id,
        signal(),
      ),
    ).toEqual(removed);
    const overlap = await adapter.readMemberRoles(
      server,
      zeroMember,
      null,
      signal(),
    );
    expect(overlap.assignedRoleIds).toEqual([context.duplicate().id]);
    expect(overlap.permissionPresentation.explicitGrants).toEqual(baseline);
    expect(overlap.permissionPresentation.eligibility.view_channels).toBe(true);
    const final = await adapter.removeRole(
      server,
      zeroMember,
      context.duplicate().id,
      signal(),
    );
    const reloadedAdapter = createGatewayRolesAdapter({
      apiBaseUrl: gateway.origin,
      fetch: publicFetch,
    });
    const empty = await reloadedAdapter.readMemberRoles(
      server,
      zeroMember,
      null,
      signal(),
    );
    expect(empty.accessVersion).toBe(final.accessVersion);
    expect(empty.assignedRoleIds).toEqual([]);
    expect(empty.permissionPresentation.explicitGrants).toEqual([]);
    expect(empty.permissionPresentation.eligibility.view_channels).toBe(false);
  });

  it('loads >50 explicit assignments with complete presentation and recovers a real continuation 409', async () => {
    setActiveSession(context.owner());
    const firstCatalog = await adapter.list(server, null, signal());
    const lastCatalog = await adapter.list(
      server,
      firstCatalog.nextCursor,
      signal(),
    );
    const ids = [...firstCatalog.roles, ...lastCatalog.roles]
      .map((role) => role.id)
      .sort();
    expect(ids).toHaveLength(54);
    for (const id of ids)
      await adapter.assignRole(server, pagedMember, id, signal());
    const first = await adapter.readMemberRoles(
      server,
      pagedMember,
      null,
      signal(),
    );
    expect(first.assignedRoleIds).toEqual(ids.slice(0, 50));
    expect(first.nextCursor).toBeTypeOf('string');
    expect(first.permissionPresentation.explicitGrants).toEqual(baseline);
    const last = await adapter.readMemberRoles(
      server,
      pagedMember,
      first.nextCursor,
      signal(),
    );
    expect(last.assignedRoleIds).toEqual(ids.slice(50));
    expect(last.nextCursor).toBeNull();
    expect(last.accessVersion).toBe(first.accessVersion);
    expect([...first.assignedRoleIds, ...last.assignedRoleIds]).toEqual(ids);
    // A real mutation invalidates the opaque continuation; recover from page one.
    await adapter.removeRole(server, pagedMember, ids.at(-1)!, signal());
    await expect(
      adapter.readMemberRoles(server, pagedMember, first.nextCursor, signal()),
    ).rejects.toMatchObject({ code: 'version_conflict' });
    expect(requests.at(-1)?.status).toBe(409);
    const refreshed = await adapter.readMemberRoles(
      server,
      pagedMember,
      null,
      signal(),
    );
    const terminal = await adapter.readMemberRoles(
      server,
      pagedMember,
      refreshed.nextCursor,
      signal(),
    );
    expect([...refreshed.assignedRoleIds, ...terminal.assignedRoleIds]).toEqual(
      ids.slice(0, -1),
    );
    expect(terminal.accessVersion).toBe(refreshed.accessVersion);
    expect(terminal.nextCursor).toBeNull();
  });
}

export function registerMemberRoleDenialCases(
  context: MemberRoleGatewayContext,
) {
  const { adapter, server, requests } = context;
  it('rejects retired membership references while the replacement remains a zero-role incarnation', async () => {
    setActiveSession(context.owner());
    for (const action of [
      () => adapter.readMemberRoles(server, retiredMember, null, signal()),
      () =>
        adapter.assignRole(
          server,
          retiredMember,
          context.created().id,
          signal(),
        ),
      () =>
        adapter.removeRole(
          server,
          retiredMember,
          context.created().id,
          signal(),
        ),
    ]) {
      await expect(action()).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
    }
    const replacement = await adapter.readMemberRoles(
      server,
      replacementMember,
      null,
      signal(),
    );
    expect(replacement.membershipId).toBe(replacementMember);
    expect(replacement.assignedRoleIds).toEqual([]);
    expect(replacement.permissionPresentation.explicitGrants).toEqual([]);
  });

  it('allows a self-assignment read but denies privileged member operations and outsider access safely', async () => {
    setActiveSession(context.member());
    const ownRoles = await adapter.readMemberRoles(
      server,
      ordinaryMember,
      null,
      signal(),
    );
    expect(ownRoles.assignedRoleIds).toEqual([context.defaultId]);
    for (const action of [
      () => adapter.listMembers(server, null, signal()),
      () =>
        adapter.assignRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
      () =>
        adapter.removeRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
    ]) {
      await expect(action()).rejects.toMatchObject({ code: 'forbidden' });
      expect(requests.at(-1)?.status).toBe(403);
    }

    setActiveSession(context.outsider());
    for (const action of [
      () => adapter.listMembers(server, null, signal()),
      () => adapter.readMemberRoles(server, ordinaryMember, null, signal()),
      () =>
        adapter.assignRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
      () =>
        adapter.removeRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
    ]) {
      await expect(action()).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
    }
    setActiveSession(context.owner());
    const ordinary = await adapter.readMemberRoles(
      server,
      ordinaryMember,
      null,
      signal(),
    );
    expect(ordinary.assignedRoleIds).toEqual([context.defaultId]);
  });
}

export function registerRevokedMemberRoleCases(
  context: MemberRoleGatewayContext,
) {
  const { adapter, server, requests } = context;
  it('rejects all member operations through the genuinely revoked session', async () => {
    // The preceding catalog test revoked this genuine session. Run its member
    // assertions separately so missing member APIs cannot hide catalog failures.
    setActiveSession(context.member());
    for (const action of [
      () => adapter.listMembers(server, null, signal()),
      () => adapter.readMemberRoles(server, ordinaryMember, null, signal()),
      () =>
        adapter.assignRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
      () =>
        adapter.removeRole(
          server,
          ordinaryMember,
          context.created().id,
          signal(),
        ),
    ]) {
      await expect(action()).rejects.toMatchObject({ code: 'session_expired' });
      expect(requests.at(-1)?.status).toBe(401);
    }
    setActiveSession(context.owner());
  });
}
