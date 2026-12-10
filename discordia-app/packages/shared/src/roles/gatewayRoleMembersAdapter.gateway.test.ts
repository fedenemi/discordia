import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import type { ServerRole } from './roles';

// Missing input must fail, rather than quietly presenting a skipped acceptance.
const gatewayInput = process.env.DISCORDIA_ROLE_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_ROLE_TEST_STATE_FILE;
const keyFile = process.env.USERS_AUTH_PRIVATE_KEY_PATH;
if (
  !gatewayInput ||
  !stateFile ||
  !keyFile ||
  process.env.DISCORDIA_ROLE_TEST_SUITE !== 'members'
) {
  throw new Error(
    'Role-member acceptance requires the members driver, private metadata and disposable signing key.',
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
    'Role-member acceptance requires the disposable public loopback Gateway origin.',
  );
}
const metadata: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
if (
  !metadata ||
  typeof metadata !== 'object' ||
  !('server_id' in metadata) ||
  !('default_role_id' in metadata) ||
  typeof metadata.server_id !== 'string' ||
  typeof metadata.default_role_id !== 'string'
) {
  throw new Error(
    'Role-member acceptance requires projected public fixture IDs.',
  );
}
if (Object.keys(metadata).sort().join(',') !== 'default_role_id,server_id') {
  throw new Error(
    'Role-member metadata must contain only the two public fixture IDs.',
  );
}
const server = metadata.server_id;
const defaultRoleId = metadata.default_role_id;
const pagedRoleId = '00000000-0000-4000-8000-000000002195';
const managementRoleId = '00000000-0000-4000-8000-000000003195';
const targetId = '00000000-0000-4000-8000-000000001175';
const targetUserId = '00000000-0000-4000-8000-000000000175';
const unassignedMembershipId = '00000000-0000-4000-8000-000000001180';
const absentId = '00000000-0000-4000-8000-000000999999';
const requests: { method: string; path: string; status: number }[] = [];
const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.origin !== gateway.origin)
    throw new Error('Member acceptance attempted a non-Gateway request.');
  if (
    !url.pathname.startsWith('/api/v1/servers/') &&
    !url.pathname.startsWith('/api/v1/users/sessions')
  )
    throw new Error(
      'Member acceptance attempted profile enrichment or an unrelated request.',
    );
  const keys: string[] = [];
  new Headers(init?.headers).forEach((_value, key) => keys.push(key));
  if (keys.some((key) => key.startsWith('x-discordia-')))
    throw new Error('App supplied a reserved identity header.');
  const response = await fetch(input, init);
  requests.push({
    method: init?.method ?? 'GET',
    path: url.pathname,
    status: response.status,
  });
  // Servers-owned errors and successful member results keep its no-store contract;
  // Gateway session rejection retains Gateway's separately owned response headers.
  if (url.pathname.endsWith('/members') && response.status !== 401)
    expect(response.headers.get('cache-control')).toBe('no-store');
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
const read = (role: string, cursor: string | null = null) =>
  adapter.listMembers(server, role, cursor, signal());
let owner: AuthenticatedSession;
let member: AuthenticatedSession;
let outsider: AuthenticatedSession;
let emptyRole: ServerRole;

beforeAll(async () => {
  const login = (email: string) =>
    sessionClient.createSession({
      email,
      password: 'role-catalog-test-only-password',
    });
  owner = await login('role-owner@example.test');
  member = await login('role-member@example.test');
  outsider = await login('role-outsider@example.test');
  setActiveSession(owner);
  emptyRole = await adapter.create(
    server,
    { name: 'Member acceptance empty role' },
    signal(),
  );
});
afterAll(clearActiveSession);

// Fixture mutations use the documented public contract; Shared owns only reads.
async function assignment(
  role: string,
  membership: string,
  method: 'PUT' | 'DELETE',
) {
  const response = await publicFetch(
    `${gateway.origin}/api/v1/servers/${server}/members/${membership}/roles/${role}`,
    {
      method,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${owner.accessToken}` },
    },
  );
  expect(response.status).toBe(200);
  const result: unknown = await response.json();
  expect(result).toMatchObject({
    server_id: server,
    membership_id: membership,
    role_id: role,
    assigned: method === 'PUT',
  });
}

describe(
  'Shared member reader through real Gateway and DIS-194 Servers',
  { concurrent: false, shuffle: false },
  () => {
    it('reads successful empty data and only explicitly assigned default-role memberships', async () => {
      setActiveSession(owner);
      const before = requests.length;
      expect(await read(emptyRole.id)).toEqual({
        members: [],
        nextCursor: null,
      });
      expect(requests.length - before).toBe(1);
      const defaults = await read(defaultRoleId);
      expect(defaults.nextCursor).toBeNull();
      expect(defaults.members).toHaveLength(2);
      expect(defaults.members).toContainEqual({
        membershipId: targetId,
        userId: targetUserId,
      });
      expect(
        defaults.members.some(
          (row) => row.membershipId === unassignedMembershipId,
        ),
      ).toBe(false);
      for (const row of defaults.members)
        expect(Object.keys(row).sort()).toEqual(['membershipId', 'userId']);
    });
    it('observes public assignment and removal on an explicit first-page refresh', async () => {
      await assignment(emptyRole.id, targetId, 'PUT');
      expect(await read(emptyRole.id)).toEqual({
        members: [{ membershipId: targetId, userId: targetUserId }],
        nextCursor: null,
      });
      await assignment(emptyRole.id, targetId, 'DELETE');
      expect(await read(emptyRole.id)).toEqual({
        members: [],
        nextCursor: null,
      });
    });
    it('reads >50 fixtures in one bounded first page and one final continuation', async () => {
      const before = requests.length;
      const first = await read(pagedRoleId);
      expect(first.members).toHaveLength(50);
      expect(first.nextCursor).toBe(first.members.at(-1)?.membershipId);
      expect(requests.length - before).toBe(1);
      const last = await read(pagedRoleId, first.nextCursor);
      expect(last.members).toHaveLength(5);
      expect(last.nextCursor).toBeNull();
      expect(requests.length - before).toBe(2);
      const all = [...first.members, ...last.members];
      expect(all).toEqual(
        Array.from({ length: 55 }, (_, index) => ({
          membershipId: `00000000-0000-4000-8000-${String(2001 + index).padStart(12, '0')}`,
          userId: `00000000-0000-4000-8000-${String(3001 + index).padStart(12, '0')}`,
        })),
      );
      for (const row of all)
        expect(Object.keys(row).sort()).toEqual(['membershipId', 'userId']);
    });
    it('rejects an invalidated cursor and sees fresh assignments after explicit restart', async () => {
      const first = await read(pagedRoleId);
      expect(first.nextCursor).not.toBeNull();
      const cursor = first.nextCursor!;
      await assignment(pagedRoleId, cursor, 'DELETE');
      const before = requests.length;
      await expect(read(pagedRoleId, cursor)).rejects.toMatchObject({
        code: 'invalid_cursor',
      });
      expect(requests.at(-1)?.status).toBe(422);
      expect(requests.length - before).toBe(1);
      const restarted = await read(pagedRoleId);
      expect(restarted.members).toHaveLength(50);
      expect(restarted.members.some((row) => row.membershipId === cursor)).toBe(
        false,
      );
      const last = await read(pagedRoleId, restarted.nextCursor);
      expect(last.members).toHaveLength(4);
      expect(last.nextCursor).toBeNull();
    });
    it('rechecks authority on continuation and permits manage_roles without the mutation grant ceiling', async () => {
      setActiveSession(member);
      await expect(read(pagedRoleId)).rejects.toMatchObject({
        code: 'forbidden',
      });
      expect(requests.at(-1)?.status).toBe(403);
      await assignment(managementRoleId, targetId, 'PUT');
      await assignment(defaultRoleId, targetId, 'DELETE');
      const first = await read(pagedRoleId);
      expect(first.members).toHaveLength(50);
      // The member has manage_roles only; the target role has five grants they lack.
      expect(await read(defaultRoleId)).toMatchObject({ nextCursor: null });
      await assignment(managementRoleId, targetId, 'DELETE');
      await expect(read(pagedRoleId, first.nextCursor)).rejects.toMatchObject({
        code: 'forbidden',
      });
      expect(requests.at(-1)?.status).toBe(403);
      setActiveSession(owner);
      expect((await read(pagedRoleId, first.nextCursor)).members).toHaveLength(
        4,
      );
      await assignment(defaultRoleId, targetId, 'PUT');
    });
    it('returns safe unavailable results for missing role/server and outsider scope', async () => {
      setActiveSession(owner);
      await expect(read(absentId)).rejects.toMatchObject({
        code: 'unavailable',
      });
      expect(requests.at(-1)?.status).toBe(404);
      await expect(
        adapter.listMembers(absentId, pagedRoleId, null, signal()),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(requests.at(-1)?.status).toBe(404);
      setActiveSession(outsider);
      await expect(read(pagedRoleId)).rejects.toMatchObject({
        code: 'unavailable',
      });
      expect(requests.at(-1)?.status).toBe(404);
    });
    it('rejects a correctly signed expired access token through Gateway', async () => {
      // Sign only with this driver's ephemeral Users key. Preserve authentic JWT
      // claims and session identity; expiry is the sole deliberately invalid claim.
      const [header, encodedClaims] = owner.accessToken.split('.');
      expect(
        JSON.parse(Buffer.from(header, 'base64url').toString('utf8')).alg,
      ).toBe('RS256');
      const claims = JSON.parse(
        Buffer.from(encodedClaims, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      const expiredAt = Math.floor(Date.now() / 1000) - 3600;
      const payload = Buffer.from(
        JSON.stringify({
          ...claims,
          iat: expiredAt - 60,
          exp: expiredAt,
        }),
      ).toString('base64url');
      const unsigned = `${header}.${payload}`;
      const signature = sign(
        'RSA-SHA256',
        Buffer.from(unsigned),
        createPrivateKey(readFileSync(keyFile)),
      ).toString('base64url');
      setActiveSession({ ...owner, accessToken: `${unsigned}.${signature}` });
      await expect(read(pagedRoleId)).rejects.toMatchObject({
        code: 'session_expired',
      });
      expect(requests.at(-1)?.status).toBe(401);
    });
    it('sends nothing without a local session and rejects a genuinely revoked session', async () => {
      clearActiveSession();
      const before = requests.length;
      await expect(read(pagedRoleId)).rejects.toMatchObject({
        code: 'session_expired',
      });
      expect(requests.length).toBe(before);
      setActiveSession(member);
      await sessionClient.revokeCurrentSession(member.refreshToken);
      await expect(read(pagedRoleId)).rejects.toMatchObject({
        code: 'session_expired',
      });
      expect(requests.at(-1)?.status).toBe(401);
      setActiveSession(owner);
      expect((await read(pagedRoleId)).members).toHaveLength(50);
    });
  },
);
