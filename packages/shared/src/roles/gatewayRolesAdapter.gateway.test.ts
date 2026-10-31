import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import { validateRoleName, type ServerRole } from './roles';
import { baseline } from './testFixtures';
import {
  registerMemberRoleReadAndPairCases,
  registerMemberRoleDenialCases,
  registerRevokedMemberRoleCases,
} from './memberRoles.gatewayCases';

// Only the narrow App runner supplies these. Never silently skip live acceptance.
const gatewayInput = process.env.DISCORDIA_ROLE_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_ROLE_TEST_STATE_FILE;
if (!gatewayInput || !stateFile) {
  throw new Error(
    'Role Gateway acceptance requires both test-only runtime inputs.',
  );
}
const gateway = new URL(gatewayInput);
if (
  gateway.protocol !== 'http:' ||
  !['127.0.0.1', 'localhost'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash ||
  gateway.username ||
  gateway.password
) {
  throw new Error(
    'Role acceptance requires the disposable public loopback Gateway origin.',
  );
}
// The DIS-174 bootstrap file contains credentials: project only its public IDs.
const privateState: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
if (
  !privateState ||
  typeof privateState !== 'object' ||
  !('server_id' in privateState) ||
  !('default_role_id' in privateState) ||
  !('member_membership_id' in privateState) ||
  !('foreign_role_id' in privateState) ||
  typeof privateState.server_id !== 'string' ||
  typeof privateState.default_role_id !== 'string' ||
  typeof privateState.member_membership_id !== 'string' ||
  typeof privateState.foreign_role_id !== 'string'
) {
  throw new Error('Role acceptance bootstrap metadata is incomplete.');
}
const server = privateState.server_id;
const defaultId = privateState.default_role_id;
const memberMembershipId = privateState.member_membership_id;
const foreignId = privateState.foreign_role_id;
const path = `/api/v1/servers/${server}/roles`;
const requests: { method: string; path: string; status: number }[] = [];
const REQUEST_SPACING_MS = 750;
let nextDispatchAt = 0;
let dispatchQueue = Promise.resolve();

// The real edge allows 120 requests/minute/IP. Pace all acceptance calls,
// including session and catalog fixture traffic, to at most 80/minute with
// margin for the driver's bootstrap calls. Reserving slots synchronously also
// spaces simultaneous callers. Each slot dispatches once; no mutation is retried.
async function paceAcceptanceRequest() {
  const slot = dispatchQueue.then(async () => {
    const wait = Math.max(0, nextDispatchAt - Date.now());
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    nextDispatchAt = Date.now() + REQUEST_SPACING_MS;
  });
  dispatchQueue = slot;
  await slot;
}

const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.origin !== gateway.origin)
    throw new Error('App role acceptance attempted a non-Gateway request.');
  const headers = new Headers(init?.headers);
  let reservedHeader = false;
  headers.forEach((_value, key) => {
    if (key.startsWith('x-discordia-')) reservedHeader = true;
  });
  if (reservedHeader) {
    throw new Error('App supplied a reserved trusted identity header.');
  }
  if (url.pathname.startsWith(`/api/v1/servers/${server}/`)) {
    expect(init?.cache).toBe('no-store');
  }
  await paceAcceptanceRequest();
  const response = await fetch(input, init);
  if (url.pathname.includes('/members') && response.status !== 401) {
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  if (init?.method === 'PUT' && url.pathname.endsWith('/permissions')) {
    expect(init.cache).toBe('no-store');
    // Gateway session rejection keeps its existing edge response contract.
    // These statuses identify Servers-owned replacement results instead.
    if ([200, 403, 404, 409, 422].includes(response.status)) {
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  }
  requests.push({
    method: init?.method ?? 'GET',
    path: url.pathname,
    status: response.status,
  });
  return response;
};
const sessionClient = createGatewaySessionClient({
  apiBaseUrl: gateway.origin,
  refreshTokenDelivery: 'body',
  fetch: publicFetch,
});
const adapter = createGatewayRolesAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
});
const signal = () => new AbortController().signal;
const postCount = () =>
  requests.filter(
    (request) => request.method === 'POST' && request.path === path,
  ).length;
let owner: AuthenticatedSession;
let member: AuthenticatedSession;
let outsider: AuthenticatedSession;
let secondAssignee: AuthenticatedSession;
let created: ServerRole;
let duplicate: ServerRole;

beforeAll(async () => {
  // Known disposable accounts come from the existing DIS-174 fixture SQL.
  const login = (email: string) =>
    sessionClient.createSession({
      email,
      password: 'role-catalog-test-only-password',
    });
  owner = await login('role-owner@example.test');
  member = await login('role-member@example.test');
  outsider = await login('role-outsider@example.test');
  secondAssignee = await login('role-peer@example.test');
});
afterAll(clearActiveSession);

describe(
  'App role adapter through real Gateway, Users and DIS-179 permissions plus DIS-190 deletion',
  { concurrent: false, shuffle: false },
  () => {
    it('creates one authoritative tail role, refreshes its ID and preserves the bootstrap default', async () => {
      setActiveSession(owner);
      const initial = await adapter.list(server, null, signal());
      expect(initial.nextCursor).toBeNull();
      expect(initial.roles).toHaveLength(1);
      const bootstrap = initial.roles[0];
      expect(bootstrap).toMatchObject({
        id: defaultId,
        name: 'Member',
        isDefault: true,
        permissions: baseline,
        version: 1,
        hierarchyPosition: 0,
      });
      const before = postCount();
      created = await adapter.create(
        server,
        { name: '  App Role  TEAM  ' },
        signal(),
      );
      expect(postCount() - before).toBe(1);
      expect(requests.at(-1)?.status).toBe(201);
      expect(created).toMatchObject({
        serverId: server,
        name: 'App Role  TEAM',
        permissions: baseline,
        version: 1,
        hierarchyPosition: bootstrap.hierarchyPosition + 1,
        isDefault: false,
      });
      expect(Object.keys(created).sort()).toEqual([
        'hierarchyPosition',
        'id',
        'isDefault',
        'name',
        'permissions',
        'serverId',
        'version',
      ]);
      const refreshed = await adapter.list(server, null, signal());
      expect(refreshed.roles).toEqual([bootstrap, created]);
      // Observable rows, not Gateway retries configuration, prove this ordinary create.
      expect(refreshed.roles.length - initial.roles.length).toBe(1);
      expect(
        refreshed.roles.filter((role) => role.isDefault).map((role) => role.id),
      ).toEqual([defaultId]);
    });

    it('allows a deliberately repeated equal name as a second distinct role', async () => {
      setActiveSession(owner);
      const before = postCount();
      duplicate = await adapter.create(
        server,
        { name: created.name },
        signal(),
      );
      expect(postCount() - before).toBe(1);
      expect(duplicate.id).not.toBe(created.id);
      expect(duplicate.name).toBe(created.name);
      expect(duplicate.hierarchyPosition).toBe(created.hierarchyPosition + 1);
      const refreshed = await adapter.list(server, null, signal());
      expect(refreshed.roles.map((role) => role.id)).toEqual([
        defaultId,
        created.id,
        duplicate.id,
      ]);
    });

    it('reorders once with the observed catalog revision, rejects a stale command, and restores the fixture', async () => {
      setActiveSession(owner);
      const initial = await adapter.list(server, null, signal());
      const observedVersion = initial.accessVersion;
      if (!observedVersion || !adapter.reorder) {
        throw new Error('Role ordering contract is unavailable.');
      }
      const moved = await adapter.reorder(
        server,
        {
          roleId: created.id,
          beforeRoleId: null,
          accessVersion: observedVersion,
        },
        signal(),
      );
      expect(moved.role).toMatchObject({
        id: created.id,
        hierarchyPosition: 2,
      });
      expect(BigInt(moved.accessVersion)).toBeGreaterThan(
        BigInt(observedVersion),
      );
      const afterMove = await adapter.list(server, null, signal());
      expect(afterMove.roles.map((item) => item.id)).toEqual([
        defaultId,
        duplicate.id,
        created.id,
      ]);
      await expect(
        adapter.reorder(
          server,
          {
            roleId: created.id,
            beforeRoleId: duplicate.id,
            accessVersion: observedVersion,
          },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'version_conflict' });
      const restored = await adapter.reorder(
        server,
        {
          roleId: created.id,
          beforeRoleId: duplicate.id,
          accessVersion: afterMove.accessVersion!,
        },
        signal(),
      );
      expect(restored.role).toMatchObject({
        id: created.id,
        hierarchyPosition: 1,
      });
      const catalog = await adapter.list(server, null, signal());
      created = catalog.roles.find((item) => item.id === created.id)!;
      duplicate = catalog.roles.find((item) => item.id === duplicate.id)!;
      expect(catalog.roles.map((item) => item.id)).toEqual([
        defaultId,
        created.id,
        duplicate.id,
      ]);
    });

    it('lets an ordinary member list but denies creation without changing rows', async () => {
      setActiveSession(member);
      const before = await adapter.list(server, null, signal());
      expect(before.roles.map((role) => role.id)).toEqual([
        defaultId,
        created.id,
        duplicate.id,
      ]);
      const posts = postCount();
      await expect(
        adapter.create(server, { name: 'Denied' }, signal()),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(requests.at(-1)?.status).toBe(403);
      expect(postCount() - posts).toBe(1);
      const after = await adapter.list(server, null, signal());
      expect(after.roles.map((role) => role.id)).toEqual(
        before.roles.map((role) => role.id),
      );
      expect(after.roles).toHaveLength(before.roles.length);
    });

    it('denies outsider catalog and create without leaking server information', async () => {
      setActiveSession(outsider);
      await expect(adapter.list(server, null, signal())).rejects.toMatchObject({
        code: 'unavailable',
      });
      expect(requests.at(-1)?.status).toBe(404);
      await expect(
        adapter.create(server, { name: 'Outsider' }, signal()),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
      setActiveSession(owner);
      expect((await adapter.list(server, null, signal())).roles).toHaveLength(
        3,
      );
    });

    it('rejects malformed original names locally without sending and verifies Gateway 422', async () => {
      setActiveSession(owner);
      const malformed = '\nInvalid';
      expect(validateRoleName(malformed).input).toBeUndefined();
      const before = requests.length;
      await expect(
        adapter.create(server, { name: malformed }, signal()),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      expect(requests).toHaveLength(before);
      const response = await publicFetch(`${gateway.origin}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: malformed }),
        cache: 'no-store',
      });
      expect(response.status).toBe(422);
      expect(response.headers.get('cache-control')).toBe('no-store');
      await expect(
        adapter.list(server, '00000000-0000-4000-8000-000000999999', signal()),
      ).rejects.toMatchObject({ code: 'invalid_cursor' });
      expect(requests.at(-1)?.status).toBe(422);
      expect((await adapter.list(server, null, signal())).roles).toHaveLength(
        3,
      );
    });

    it('exercises every bounded page after seeding >50 role fixtures through the owning Gateway contract', async () => {
      setActiveSession(owner);
      // Fixture setup remains through Servers' public contract in the owning
      // disposable DB. It requires no production internals or fixture RPC.
      const fixtureRoles: ServerRole[] = [];
      for (let index = 0; index < 51; index += 1) {
        const before = postCount();
        fixtureRoles.push(
          await adapter.create(
            server,
            { name: `Pagination fixture ${index}` },
            signal(),
          ),
        );
        expect(postCount() - before).toBe(1);
      }
      setActiveSession(member);
      const all: ServerRole[] = [];
      const cursors = new Set<string>();
      let cursor: string | null = null;
      for (let pageNumber = 0; pageNumber < 3; pageNumber += 1) {
        const page = await adapter.list(server, cursor, signal());
        expect(page.roles.length).toBeLessThanOrEqual(50);
        if (pageNumber === 0) expect(page.roles).toHaveLength(50);
        all.push(...page.roles);
        if (page.nextCursor === null) break;
        expect(page.nextCursor).toBe(page.roles.at(-1)?.id);
        expect(cursors.has(page.nextCursor)).toBe(false);
        cursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      expect(all).toHaveLength(54);
      expect(new Set(all.map((role) => role.id)).size).toBe(54);
      expect(all.map((role) => role.id)).toEqual([
        defaultId,
        created.id,
        duplicate.id,
        ...fixtureRoles.map((role) => role.id),
      ]);
      for (let index = 1; index < all.length; index += 1) {
        const previous = all[index - 1];
        const current = all[index];
        expect(
          current.hierarchyPosition > previous.hierarchyPosition ||
            (current.hierarchyPosition === previous.hierarchyPosition &&
              current.id > previous.id),
        ).toBe(true);
      }
      expect(cursors.size).toBe(1);
    });

    const memberContext = {
      adapter,
      server,
      defaultId,
      gateway,
      publicFetch,
      requests,
      owner: () => owner,
      member: () => member,
      outsider: () => outsider,
      created: () => created,
      duplicate: () => duplicate,
    };
    registerMemberRoleReadAndPairCases(memberContext);

    it('selects through Gateway, reauthorizes repeated selection, and reconciles catalog markers without changing role revisions', async () => {
      setActiveSession(owner);
      const selectionPath = `/api/v1/servers/${server}/default-role`;
      const count = () =>
        requests.filter(
          (request) =>
            request.method === 'PUT' && request.path === selectionPath,
        ).length;
      const before = count();
      const selected = await adapter.selectDefault(
        server,
        { roleId: created.id },
        signal(),
      );
      expect(count() - before).toBe(1);
      expect(requests.at(-1)).toEqual({
        method: 'PUT',
        path: selectionPath,
        status: 200,
      });
      expect(selected).toEqual({ ...created, isDefault: true });
      const repeated = await adapter.selectDefault(
        server,
        { roleId: created.id },
        signal(),
      );
      expect(repeated).toEqual(selected);
      expect(count() - before).toBe(2);
      const first = await adapter.list(server, null, signal());
      const last = await adapter.list(server, first.nextCursor, signal());
      const roles = [...first.roles, ...last.roles];
      expect(roles).toHaveLength(54);
      expect(
        roles.filter((role) => role.isDefault).map((role) => role.id),
      ).toEqual([created.id]);
      expect(roles.find((role) => role.id === defaultId)).toMatchObject({
        isDefault: false,
        version: 1,
      });
      expect(roles.find((role) => role.id === created.id)).toEqual(selected);
      expect(roles.find((role) => role.id === duplicate.id)).toEqual(duplicate);
    });

    it('denies ordinary-member selection even of the current default and leaves the setting unchanged', async () => {
      setActiveSession(member);
      const before = requests.length;
      await expect(
        adapter.selectDefault(server, { roleId: created.id }, signal()),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(requests.length - before).toBe(1);
      expect(requests.at(-1)?.status).toBe(403);
      const catalog = await adapter.list(server, null, signal());
      expect(
        catalog.roles.filter((role) => role.isDefault).map((role) => role.id),
      ).toEqual([created.id]);
    });

    it('denies inaccessible-server selection without exposing server details or changing the setting', async () => {
      setActiveSession(outsider);
      const before = requests.length;
      const error = await adapter
        .selectDefault(server, { roleId: defaultId }, signal())
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'unavailable' });
      expect(String(error)).not.toContain(server);
      expect(requests.length - before).toBe(1);
      expect(requests.at(-1)?.status).toBe(404);
      setActiveSession(owner);
      const catalog = await adapter.list(server, null, signal());
      expect(
        catalog.roles.filter((role) => role.isDefault).map((role) => role.id),
      ).toEqual([created.id]);
    });

    it('deletes an assigned non-default role once, refreshes the catalog, and preserves the overlapping default role', async () => {
      setActiveSession(owner);
      // Selection and denial acceptance above deliberately leave created as
      // default. Start deletion acceptance only after restoring through Gateway
      // and reading authoritative metadata; bootstrap objects are not a reset.
      const restored = await adapter.selectDefault(
        server,
        { roleId: defaultId },
        signal(),
      );
      expect(restored).toMatchObject({
        id: defaultId,
        isDefault: true,
        permissions: baseline,
        version: 1,
      });
      const baselineFirst = await adapter.list(server, null, signal());
      const baselineLast = await adapter.list(
        server,
        baselineFirst.nextCursor,
        signal(),
      );
      const deletionBaseline = [...baselineFirst.roles, ...baselineLast.roles];
      expect(deletionBaseline).toHaveLength(54);
      expect(
        deletionBaseline
          .filter((role) => role.isDefault)
          .map((role) => role.id),
      ).toEqual([defaultId]);
      expect(deletionBaseline.find((role) => role.id === defaultId)).toEqual(
        restored,
      );
      const refreshedCreated = deletionBaseline.find(
        (role) => role.id === created.id,
      );
      if (!refreshedCreated) throw new Error('Deletion target is missing.');
      expect(refreshedCreated).toEqual(created);
      created = refreshedCreated;
      const assigned = await adapter.create(
        server,
        { name: 'Assigned deletion fixture' },
        signal(),
      );
      // The existing approved bodyless Gateway contract seeds the assignment.
      // There is no App assignment reader or inferred effective-permission store.
      const assignment = await publicFetch(
        `${gateway.origin}/api/v1/servers/${server}/members/${memberMembershipId}/roles/${assigned.id}`,
        {
          method: 'PUT',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${owner.accessToken}` },
        },
      );
      expect(assignment.status).toBe(200);
      expect(await assignment.json()).toMatchObject({
        role_id: assigned.id,
        membership_id: memberMembershipId,
        assigned: true,
      });
      const before = requests.length;
      expect(
        await adapter.delete(
          server,
          { roleId: assigned.id, version: assigned.version },
          signal(),
        ),
      ).toBeUndefined();
      expect(requests.slice(before)).toEqual([
        { method: 'DELETE', path: `${path}/${assigned.id}`, status: 204 },
      ]);
      setActiveSession(member);
      const first = await adapter.list(server, null, signal());
      const last = await adapter.list(server, first.nextCursor, signal());
      const refreshed = [...first.roles, ...last.roles];
      expect(refreshed).toHaveLength(54);
      expect(refreshed.some((role) => role.id === assigned.id)).toBe(false);
      expect(refreshed.find((role) => role.id === defaultId)).toMatchObject({
        isDefault: true,
        permissions: baseline,
      });
      setActiveSession(owner);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const count = requests.length;
        await expect(
          adapter.delete(
            server,
            { roleId: assigned.id, version: assigned.version },
            signal(),
          ),
        ).rejects.toMatchObject({ code: 'unavailable' });
        expect(requests.slice(count)).toEqual([
          { method: 'DELETE', path: `${path}/${assigned.id}`, status: 404 },
        ]);
      }
    });

    it('rejects the current default before stale version, and distinguishes a stale non-default revision', async () => {
      setActiveSession(owner);
      for (const version of [1, 2]) {
        await expect(
          adapter.delete(server, { roleId: defaultId, version }, signal()),
        ).rejects.toMatchObject({ code: 'default_role' });
        expect(requests.at(-1)?.status).toBe(409);
      }
      await expect(
        adapter.delete(
          server,
          { roleId: created.id, version: created.version + 1 },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'version_conflict' });
      expect(requests.at(-1)?.status).toBe(409);
      const first = await adapter.list(server, null, signal());
      expect(first.roles.find((role) => role.id === created.id)).toEqual(
        created,
      );
    });

    registerMemberRoleDenialCases(memberContext);

    it('denies member deletion and hides inaccessible scope without changing the catalog', async () => {
      setActiveSession(member);
      await expect(
        adapter.delete(
          server,
          { roleId: created.id, version: created.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(requests.at(-1)?.status).toBe(403);
      setActiveSession(outsider);
      await expect(
        adapter.delete(
          server,
          { roleId: created.id, version: created.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
      setActiveSession(owner);
      await expect(
        adapter.delete(
          '00000000-0000-4000-8000-000000999999',
          { roleId: created.id, version: created.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
      expect(
        (await adapter.list(server, null, signal())).roles.find(
          (role) => role.id === created.id,
        ),
      ).toEqual(created);
    });

    it('validates observed deletion versions locally and enforces strict version-only input through Gateway', async () => {
      setActiveSession(owner);
      const before = requests.length;
      await expect(
        adapter.delete(server, { roleId: created.id, version: 0 }, signal()),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      expect(requests).toHaveLength(before);
      for (const body of [
        { version: 0 },
        { version: created.version, name: created.name },
      ]) {
        const response = await publicFetch(
          `${gateway.origin}${path}/${created.id}`,
          {
            method: 'DELETE',
            cache: 'no-store',
            headers: {
              Authorization: `Bearer ${owner.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          },
        );
        expect(response.status).toBe(422);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    });

    it('replaces the assignees complete grants, checks no-op and rejects stale writes before fresh access recomputation', async () => {
      const capability = async (actor: AuthenticatedSession) => {
        const response = await publicFetch(
          `${gateway.origin}/api/v1/servers/${server}`,
          {
            headers: { Authorization: `Bearer ${actor.accessToken}` },
            cache: 'no-store',
          },
        );
        expect(response.status).toBe(200);
        const navigation = await response.json();
        expect(typeof navigation.can_manage_messages).toBe('boolean');
        return navigation.can_manage_messages as boolean;
      };
      const capabilities = () =>
        Promise.all([member, secondAssignee].map(capability));
      expect(await capabilities()).toEqual([false, false]);
      setActiveSession(owner);
      const initial = (await adapter.list(server, null, signal())).roles.find(
        (row) => row.id === defaultId,
      )!;
      const before = requests.filter(
        (request) => request.method === 'PUT',
      ).length;
      const granted = await adapter.replacePermissions(
        server,
        defaultId,
        {
          permissions: ['view_channels', 'manage_messages', 'manage_messages'],
          version: initial.version,
        },
        signal(),
      );
      expect(
        requests.filter((request) => request.method === 'PUT').length - before,
      ).toBe(1);
      expect(granted).toEqual({
        ...initial,
        permissions: ['manage_messages', 'view_channels'],
        version: initial.version + 1,
      });
      const reloaded = (await adapter.list(server, null, signal())).roles.find(
        (row) => row.id === defaultId,
      );
      expect(reloaded).toEqual(granted);
      const noOp = await adapter.replacePermissions(
        server,
        defaultId,
        { permissions: granted.permissions, version: granted.version },
        signal(),
      );
      expect(noOp).toEqual(granted);
      for (const permissions of [granted.permissions, []]) {
        await expect(
          adapter.replacePermissions(
            server,
            defaultId,
            { permissions, version: initial.version },
            signal(),
          ),
        ).rejects.toMatchObject({ code: 'version_conflict' });
        expect(requests.at(-1)?.status).toBe(409);
        expect(
          (await adapter.list(server, null, signal())).roles.find(
            (row) => row.id === defaultId,
          ),
        ).toEqual(granted);
      }
      expect(await capabilities()).toEqual([true, true]);
      const removed = await adapter.replacePermissions(
        server,
        defaultId,
        { permissions: ['view_channels'], version: granted.version },
        signal(),
      );
      expect(removed.version).toBe(granted.version + 1);
      expect(removed.permissions).toEqual(['view_channels']);
      expect(await capabilities()).toEqual([false, false]);
      // Each GET recomputes a current hint; these observations are not a lease
      // or proof of broker delivery/socket eviction on another client.
    });
    it('rejects ordinary member and outsider edits without changing the role', async () => {
      setActiveSession(owner);
      const before = (await adapter.list(server, null, signal())).roles.find(
        (row) => row.id === defaultId,
      )!;
      for (const [actor, code, status] of [
        [member, 'forbidden', 403],
        [outsider, 'unavailable', 404],
      ] as const) {
        setActiveSession(actor);
        await expect(
          adapter.replacePermissions(
            server,
            defaultId,
            { permissions: [], version: before.version },
            signal(),
          ),
        ).rejects.toMatchObject({ code });
        expect(requests.at(-1)?.status).toBe(status);
      }
      setActiveSession(owner);
      expect(
        (await adapter.list(server, null, signal())).roles.find(
          (row) => row.id === defaultId,
        ),
      ).toEqual(before);
    });
    it('hides foreign and missing role targets from authorized and outsider callers', async () => {
      // The isolated runner supplies a genuine role from its second server.
      for (const actor of [owner, outsider]) {
        setActiveSession(actor);
        for (const target of [
          foreignId,
          '00000000-0000-4000-8000-000000999999',
        ]) {
          const error = await adapter
            .replacePermissions(
              server,
              target,
              { permissions: [], version: 1 },
              signal(),
            )
            .catch((failure: unknown) => failure);
          expect(error).toMatchObject({ code: 'unavailable' });
          expect(String(error)).not.toContain(foreignId);
          expect(requests.at(-1)?.status).toBe(404);
        }
      }
    });
    it('receives no-store 422 for invalid permission replacement transport without mutation', async () => {
      setActiveSession(owner);
      const before = (await adapter.list(server, null, signal())).roles.find(
        (row) => row.id === defaultId,
      )!;
      for (const input of [
        { permissions: ['unknown'], version: before.version },
        { permissions: [], version: String(before.version) },
        {
          permissions: [],
          version: before.version,
          actor_id: owner.identity.userId,
        },
      ]) {
        const response = await publicFetch(
          `${gateway.origin}${path}/${defaultId}/permissions`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${owner.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(input),
            cache: 'no-store',
          },
        );
        expect(response.status).toBe(422);
      }
      expect(
        (await adapter.list(server, null, signal())).roles.find(
          (row) => row.id === defaultId,
        ),
      ).toEqual(before);
    });
    it('accepts an empty unassigned set and preserves an assigned administrators grants after the own-administrator 409', async () => {
      setActiveSession(owner);
      const empty = await adapter.replacePermissions(
        server,
        created.id,
        { permissions: [], version: created.version },
        signal(),
      );
      expect(empty.permissions).toEqual([]);
      expect(empty.version).toBe(created.version + 1);
      const current = (await adapter.list(server, null, signal())).roles.find(
        (row) => row.id === defaultId,
      )!;
      const administrative = await adapter.replacePermissions(
        server,
        defaultId,
        {
          permissions: ['administrator', 'view_channels'],
          version: current.version,
        },
        signal(),
      );
      // The bootstrap assigned this role to the owner. Owner status cannot
      // bypass Servers' protection for removing one's assigned administrator.
      await expect(
        adapter.replacePermissions(
          server,
          defaultId,
          { permissions: ['view_channels'], version: administrative.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'own_administrator_removal' });
      expect(requests.at(-1)?.status).toBe(409);
      expect(
        (await adapter.list(server, null, signal())).roles.find(
          (row) => row.id === defaultId,
        ),
      ).toEqual(administrative);
    });

    it('sends nothing for missing local session and receives real 401 after revocation', async () => {
      clearActiveSession();
      const before = requests.length;
      await expect(adapter.list(server, null, signal())).rejects.toMatchObject({
        code: 'session_expired',
      });
      await expect(
        adapter.create(server, { name: 'Missing session' }, signal()),
      ).rejects.toMatchObject({ code: 'session_expired' });
      await expect(
        adapter.selectDefault(server, { roleId: created.id }, signal()),
      ).rejects.toMatchObject({ code: 'session_expired' });
      await expect(
        adapter.replacePermissions(
          server,
          defaultId,
          { permissions: [], version: 1 },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'session_expired' });
      await expect(
        adapter.delete(
          server,
          { roleId: created.id, version: created.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'session_expired' });
      expect(requests).toHaveLength(before);
      setActiveSession(member);
      await sessionClient.revokeCurrentSession(member.refreshToken);
      // Keep the genuine now-revoked access session locally to exercise Gateway.
      await expect(adapter.list(server, null, signal())).rejects.toMatchObject({
        code: 'session_expired',
      });
      expect(requests.at(-1)?.status).toBe(401);
      await expect(
        adapter.replacePermissions(
          server,
          defaultId,
          { permissions: [], version: 1 },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'session_expired' });
      expect(requests.at(-1)?.status).toBe(401);
      await expect(
        adapter.create(server, { name: 'Revoked session' }, signal()),
      ).rejects.toMatchObject({ code: 'session_expired' });
      expect(requests.at(-1)?.status).toBe(401);
      await expect(
        adapter.selectDefault(server, { roleId: created.id }, signal()),
      ).rejects.toMatchObject({ code: 'session_expired' });
      await expect(
        adapter.delete(
          server,
          { roleId: created.id, version: created.version },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'session_expired' });
      expect(requests.at(-1)?.status).toBe(401);
      setActiveSession(owner);
      const first = await adapter.list(server, null, signal());
      const last = await adapter.list(server, first.nextCursor, signal());
      expect(first.roles.length + last.roles.length).toBe(54);
    });
    registerRevokedMemberRoleCases(memberContext);
  },
);
