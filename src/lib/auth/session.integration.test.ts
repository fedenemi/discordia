/// <reference types="node" />
// This harness models browser cookie/origin transport, while all server decisions
// run in real Kong, Users and PostgreSQL. Browser UI is checked separately.
import { execFileSync } from 'node:child_process';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserSessionSupport } from '../../test/session';

const realFetch = globalThis.fetch;
const base = process.env.VITE_API_BASE_URL;
const run = process.env.RUN_GATEWAY_INTEGRATION === '1';
let cookie = '';
let origin = 'http://localhost:5173';
let session: typeof import('./session');
let client: typeof import('../api/client');

function database(sql: string) {
  return execFileSync(
    'docker',
    [
      'exec',
      process.env.DISCORDIA_TEST_DB_CONTAINER!,
      'psql',
      '--username',
      'discordia_users_test_admin',
      '--dbname',
      'discordia_users_test',
      '--tuples-only',
      '--no-align',
      '--command',
      sql,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

// Do not log requests, cookies or bodies: they contain real disposable credentials.
async function browserFetch(input: RequestInfo | URL, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('Origin', origin);
  if (options.credentials === 'include' && cookie) headers.set('Cookie', cookie);
  const response = await realFetch(input, { ...options, headers });
  const setCookie = response.headers.get('set-cookie');
  if (options.credentials === 'include' && setCookie) cookie = setCookie.split(';')[0]!;
  return response;
}

describe.skipIf(!run)('real Gateway session flow', () => {
  beforeEach(async () => {
    vi.resetModules();
    browserSessionSupport();
    cookie = '';
    origin = 'http://localhost:5173';
    vi.stubGlobal('fetch', browserFetch);
    database(
      "UPDATE users SET status='active', is_staff=true WHERE email='staff@example.test'",
    );
    database("UPDATE users SET status='active' WHERE email='member@example.test'");
    session = await import('./session');
    client = await import('../api/client');
  });
  afterEach(() => {
    database("UPDATE users SET is_staff=true WHERE email='staff@example.test'");
    vi.unstubAllGlobals();
  });

  it('logs in staff, forwards trusted identity, rotates the cookie, restores and revokes', async () => {
    const store = session.sessionStore;
    await store.signIn('staff@example.test', 'backoffice test password');
    expect(store.getSnapshot().status).toBe('authenticated');
    const token = store.requireAccessToken();
    const oldCookie = cookie;
    const identity = (await client.apiRequest('/v1/messages/test', {
      headers: { 'X-Discordia-Is-Staff': 'false' },
    })) as Record<string, unknown>;
    expect(identity.is_staff).toBe('true');
    expect(identity.authorization_present).toBe(false);
    await store.renew();
    expect(cookie !== oldCookie).toBe(true);
    const reloadedTab = new session.SessionStore();
    await reloadedTab.start();
    expect(reloadedTab.getSnapshot().status).toBe('authenticated');
    await reloadedTab.signOut();
    expect(reloadedTab.getSnapshot().status).toBe('anonymous');
    const rejected = await realFetch(`${base}/v1/messages/test`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(rejected.status).toBe(401);
  });

  it('renews after Gateway rejects a genuinely expired signed access token', async () => {
    const store = session.sessionStore;
    await store.signIn('staff@example.test', 'backoffice test password');
    const current = store.getSnapshot().session!;
    const signer = `import sys,time,jwt
now=int(time.time())
with open('/run/secrets/users_auth_private_key') as source: key=source.read()
claims={'iss':'discordia-users','aud':'discordia-api','sub':sys.argv[1],'sid':sys.argv[2],'sv':1,'iat':now-600,'nbf':now-600,'exp':now-60}
print(jwt.encode(claims,key,algorithm='RS256',headers={'kid':'discordia-local-1'}))`;
    // Controlled expired browser state; private key bytes never leave Users.
    current.accessToken = execFileSync(
      'docker',
      [
        'exec',
        process.env.DISCORDIA_TEST_USERS_CONTAINER!,
        'python',
        '-c',
        signer,
        current.userId,
        current.sessionId,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    const expired = current.accessToken;
    const identity = (await client.apiRequest('/v1/messages/test')) as Record<
      string,
      unknown
    >;
    expect(identity.is_staff).toBe('true');
    expect(store.getSnapshot().session!.accessToken !== expired).toBe(true);
  });

  it('denies and revokes non-staff without trusting a forged staff header', async () => {
    await session.sessionStore.signIn('member@example.test', 'backoffice test password');
    expect(session.sessionStore.getSnapshot()).toMatchObject({
      status: 'denied',
      session: null,
    });
    expect(
      database(
        "SELECT count(*) FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.email='member@example.test' AND s.revoked_at IS NULL",
      ),
    ).toBe('0');
  });

  it('rejects bad credentials without establishing a session', async () => {
    await session.sessionStore.signIn('staff@example.test', 'wrong password');
    expect(session.sessionStore.getSnapshot()).toMatchObject({
      status: 'anonymous',
      error: 'invalid_credentials',
    });
  });

  it('ends a session when its absolute database expiry has passed', async () => {
    await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
    const id = session.sessionStore.getSnapshot().session!.sessionId;
    database(
      `UPDATE sessions SET expires_at=now()-interval '1 second', created_at=now()-interval '7 days' WHERE id='${id}'`,
    );
    await session.sessionStore.renew();
    expect(session.sessionStore.getSnapshot()).toMatchObject({
      status: 'anonymous',
      session: null,
    });
  });

  it('handles a real disallowed-origin 403 without treating it as invalid credentials', async () => {
    await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
    origin = 'http://untrusted.example';
    await session.sessionStore.renew();
    expect(session.sessionStore.getSnapshot()).toMatchObject({
      status: 'unavailable',
      error: 'untrusted_origin',
    });
    expect(session.sessionStore.getSnapshot().session !== null).toBe(true);
  });

  it('renews and rechecks staff identity when staff access is removed', async () => {
    await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
    database("UPDATE users SET is_staff=false WHERE email='staff@example.test'");
    await session.sessionStore.renew();
    expect(session.sessionStore.getSnapshot()).toMatchObject({
      status: 'denied',
      session: null,
    });
  });

  describe('server directory', () => {
    beforeAll(async () => {
      await restartGateway();
      database("UPDATE users SET status='active' WHERE email='member@example.test'");
      const owner = await memberSession();
      for (let index = 0; index < 21; index++) {
        const response = await realFetch(`${base}/v1/servers`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${owner.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: `Directory ${String(index).padStart(2, '0')}`,
            request_id: crypto.randomUUID(),
          }),
        });
        expect(response.status).toBe(201);
      }
    });

    it('lists other communities, searches literal prefixes and follows real cursors', async () => {
      const { listServers } = await import('../../features/servers/servers');
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const first = await listServers('', null);
      expect(first.servers).toHaveLength(20);
      expect(
        first.servers.every(
          server =>
            server.memberCount === 1 && Number.isFinite(Date.parse(server.createdAt)),
        ),
      ).toBe(true);
      const second = await listServers('', first.nextCursor);
      expect(second.servers).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(first.servers.some(server => server.id === second.servers[0]!.id)).toBe(
        false,
      );
      const filtered = await listServers('  dIrEcToRy 0  ', null);
      expect(filtered.servers).toHaveLength(10);
      expect((await listServers('rectory', null)).servers).toHaveLength(0);
      expect((await listServers('Directory %', null)).servers).toHaveLength(0);
      await expect(
        listServers('', '00000000-0000-4000-8000-ffffffffffff'),
      ).rejects.toMatchObject({ status: 422 });
    });

    it('rejects forged staff claims and immediately observes removed staff authority', async () => {
      const { listServers } = await import('../../features/servers/servers');
      const member = await memberSession();
      const response = await realFetch(`${base}/v1/servers/admin`, {
        headers: {
          Authorization: `Bearer ${member.access_token}`,
          'X-Discordia-Is-Staff': 'true',
        },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('cache-control')).toBe('no-store');
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      database("UPDATE users SET is_staff=false WHERE email='staff@example.test'");
      await expect(listServers('', null)).rejects.toMatchObject({ status: 403 });
      expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
    });
  });

  describe('administrative user directory', () => {
    beforeAll(async () => {
      await restartGateway();
      // A real page boundary, with profiles in the same Users-owned database.
      database(`INSERT INTO users (id,email,password_hash,status,is_staff,security_version)
        SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
          'directory' || lpad(n::text,2,'0') || '@example.test', 'unused-test-hash',
          'active', false, 1 FROM generate_series(1,52) n`);
      database(`INSERT INTO profiles (user_id,display_name)
        SELECT id, 'Directory ' || email FROM users WHERE email LIKE 'directory%'`);
    });

    it('reads minimal live pages, combines filters and observes suspension/reactivation', async () => {
      const { listUsers } = await import('../../features/users/directory');
      const { suspendUser } = await import('../../features/users/suspension');
      const { reactivateUser } = await import('../../features/users/reactivation');
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const filters = { q: 'DIRECTORY', status: 'active' as const };
      const first = await listUsers(filters, null);
      expect(first.users).toHaveLength(50);
      expect(Object.keys(first.users[0]!).sort()).toEqual([
        'created_at',
        'email',
        'id',
        'name',
        'status',
      ]);
      const last = await listUsers(filters, first.next_cursor);
      expect(last.users).toHaveLength(2);
      expect(last.next_cursor).toBeNull();
      expect(new Set([...first.users, ...last.users].map(user => user.id)).size).toBe(52);
      expect((await listUsers({ q: 'no-such-account', status: '' }, null)).users).toEqual(
        [],
      );
      expect(
        (await listUsers({ q: 'directory01@', status: 'active' }, null)).users,
      ).toHaveLength(1);

      const anchor = first.next_cursor!;
      await suspendUser(anchor);
      const suspended = await listUsers({ q: 'directory', status: 'suspended' }, null);
      expect(suspended.users.map(user => user.id)).toEqual([anchor]);
      await expect(listUsers(filters, anchor)).rejects.toMatchObject({ status: 422 });
      expect(
        (await listUsers(filters, null)).users.some(user => user.id === anchor),
      ).toBe(false);
      await reactivateUser(anchor);
      expect(
        (await listUsers({ q: 'directory', status: 'suspended' }, null)).users,
      ).toEqual([]);
      expect(
        (await listUsers(filters, null)).users.some(user => user.id === anchor),
      ).toBe(true);
    });

    it('enforces current staff authority despite a forged header', async () => {
      const { listUsers } = await import('../../features/users/directory');
      const member = await memberSession();
      const denied = await realFetch(`${base}/v1/users/admin`, {
        headers: {
          Authorization: `Bearer ${member.access_token}`,
          'X-Discordia-Is-Staff': 'true',
        },
      });
      expect(denied.status).toBe(403);
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      database("UPDATE users SET is_staff=false WHERE email='staff@example.test'");
      await expect(listUsers({ q: '', status: '' }, null)).rejects.toMatchObject({
        status: 403,
      });
      expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
    });
  });

  describe('server suspension', () => {
    beforeAll(async () => {
      await restartGateway();
    });

    it('denies and restores member access with content and membership intact', async () => {
      const { listServers } = await import('../../features/servers/servers');
      const { setServerSuspension } = await import('../../features/servers/suspension');
      const owner = await memberSession();
      const ownerHeaders = {
        Authorization: `Bearer ${owner.access_token}`,
        'Content-Type': 'application/json',
      };
      const createdResponse = await realFetch(`${base}/v1/servers`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          name: 'Suspension fixture',
          request_id: crypto.randomUUID(),
        }),
      });
      expect(createdResponse.status).toBe(201);
      const created = await createdResponse.json();
      const serverId = created.server.id as string;
      const read = async (path = '') =>
        realFetch(`${base}/v1/servers/${serverId}${path}`, { headers: ownerHeaders });
      const before = await (await read()).json();
      const roles = await (await read('/roles')).json();
      const members = await (await read('/members')).json();
      expect(before.channels.length).toBeGreaterThan(0);
      expect(roles.roles.length).toBeGreaterThan(0);
      expect(members.members.length).toBe(1);
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      await setServerSuspension(serverId, true, '  Pending investigation  ');
      const suspendedPage = await listServers('Suspension fixture', null);
      expect(suspendedPage.servers[0]!.suspendedAt).not.toBeNull();
      expect((await read()).status).toBe(404);
      expect((await read('/roles')).status).toBe(404);
      expect((await read('/members')).status).toBe(404);
      await setServerSuspension(serverId, true);
      expect(
        (await listServers('Suspension fixture', null)).servers[0]!.suspendedAt,
      ).toBe(suspendedPage.servers[0]!.suspendedAt);
      await setServerSuspension(serverId, false);
      await setServerSuspension(serverId, false);
      expect(
        (await listServers('Suspension fixture', null)).servers[0]!.suspendedAt,
      ).toBeNull();
      const restoredResponse = await read();
      expect(restoredResponse.status).toBe(200);
      expect(await restoredResponse.json()).toEqual(before);
      expect(await (await read('/roles')).json()).toEqual(roles);
      expect((await (await read('/members')).json()).members).toEqual(members.members);
    });

    it('rejects both forged non-staff commands and removed staff authority', async () => {
      const { listServers } = await import('../../features/servers/servers');
      const { setServerSuspension } = await import('../../features/servers/suspension');
      const member = await memberSession();
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const target = (await listServers('Suspension fixture', null)).servers[0]!;
      for (const method of ['POST', 'DELETE']) {
        const response = await realFetch(`${base}/v1/servers/${target.id}/suspension`, {
          method,
          headers: {
            Authorization: `Bearer ${member.access_token}`,
            'X-Discordia-Is-Staff': 'true',
            'Content-Type': 'application/json',
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        });
        expect(response.status).toBe(403);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
      expect(
        (await listServers('Suspension fixture', null)).servers[0]!.suspendedAt,
      ).toBeNull();
      database("UPDATE users SET is_staff=false WHERE email='staff@example.test'");
      await expect(setServerSuspension(target.id, true)).rejects.toMatchObject({
        status: 403,
      });
      await expect(setServerSuspension(target.id, false)).rejects.toMatchObject({
        status: 403,
      });
      expect(session.sessionStore.getSnapshot().status).toBe('authenticated');
    });
  });

  describe('account reactivation', () => {
    beforeAll(async () => {
      await restartGateway();
    });

    it('restores fresh login while old credentials stay invalid, including after a repeated command', async () => {
      const { suspendUser } = await import('../../features/users/suspension');
      const { reactivateUser } = await import('../../features/users/reactivation');
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const old = await memberSession();
      const targetId = '00000000-0000-4000-8000-000000000002';
      await suspendUser(targetId);
      await reactivateUser(targetId);
      expect(database(`SELECT status FROM users WHERE id='${targetId}'`)).toBe('active');
      const auditCount = database(
        `SELECT count(*) FROM account_actions WHERE user_id='${targetId}' AND action='reactivated'`,
      );
      expect(Number(auditCount)).toBeGreaterThan(0);
      const deniedAccess = await realFetch(`${base}/v1/users/me/profile`, {
        headers: { Authorization: `Bearer ${old.access_token}` },
      });
      expect(deniedAccess.status).toBe(401);
      const deniedRefresh = await realFetch(`${base}/v1/users/sessions/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: old.refresh_token }),
      });
      expect(deniedRefresh.status).toBe(401);
      const fresh = await memberSession();
      await reactivateUser(targetId);
      expect(
        database(
          `SELECT count(*) FROM account_actions WHERE user_id='${targetId}' AND action='reactivated'`,
        ),
      ).toBe(auditCount);
      const profile = await realFetch(`${base}/v1/users/me/profile`, {
        headers: { Authorization: `Bearer ${fresh.access_token}` },
      });
      expect(profile.status).toBe(200);
    });

    it('rejects non-staff reactivation despite a forged staff header', async () => {
      const { suspendUser } = await import('../../features/users/suspension');
      const member = await memberSession();
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const targetId = '00000000-0000-4000-8000-000000000001';
      await suspendUser(targetId);
      const response = await realFetch(
        `${base}/v1/users/admin/${targetId}/reactivations`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${member.access_token}`,
            'X-Discordia-Is-Staff': 'true',
          },
        },
      );
      expect(response.status).toBe(403);
      expect(database(`SELECT status FROM users WHERE id='${targetId}'`)).toBe(
        'suspended',
      );
    });
  });

  describe('account suspension', () => {
    beforeAll(async () => {
      await restartGateway();
    });

    it('suspends through the feature client and blocks issued credentials and future login', async () => {
      const { suspendUser } = await import('../../features/users/suspension');
      await session.sessionStore.signIn('staff@example.test', 'backoffice test password');
      const first = await memberSession();
      const second = await memberSession();
      const targetId = '00000000-0000-4000-8000-000000000002';

      await suspendUser(targetId);
      expect(database(`SELECT status FROM users WHERE id='${targetId}'`)).toBe(
        'suspended',
      );
      expect(
        database(
          `SELECT count(*) FROM sessions WHERE user_id='${targetId}' AND revoked_at IS NULL`,
        ),
      ).toBe('0');
      const auditCount = database(
        `SELECT count(*) FROM account_actions WHERE user_id='${targetId}' AND action='suspended'`,
      );
      const eventCount = database(
        `SELECT count(*) FROM identity_outbox WHERE user_id='${targetId}' AND event_type='users.session_revoked.v1'`,
      );
      expect(Number(auditCount)).toBeGreaterThan(0);
      expect(Number(eventCount)).toBeGreaterThanOrEqual(2);
      await suspendUser(targetId);
      expect(
        database(
          `SELECT count(*) FROM account_actions WHERE user_id='${targetId}' AND action='suspended'`,
        ),
      ).toBe(auditCount);
      expect(
        database(
          `SELECT count(*) FROM identity_outbox WHERE user_id='${targetId}' AND event_type='users.session_revoked.v1'`,
        ),
      ).toBe(eventCount);

      for (const credentials of [first, second]) {
        const protectedResponse = await realFetch(`${base}/v1/users/me/profile`, {
          headers: { Authorization: `Bearer ${credentials.access_token}` },
        });
        expect(protectedResponse.status).toBe(401);
        const refreshResponse = await realFetch(`${base}/v1/users/sessions/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: credentials.refresh_token }),
        });
        expect(refreshResponse.status).toBe(401);
      }
      const loginResponse = await realFetch(`${base}/v1/users/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'member@example.test',
          password: 'backoffice test password',
          refresh_token_delivery: 'body',
        }),
      });
      expect(loginResponse.status).toBe(401);
    });

    it('rejects non-staff suspension despite a forged staff header and leaves the target active', async () => {
      const member = await memberSession();
      const response = await realFetch(
        `${base}/v1/users/admin/00000000-0000-4000-8000-000000000001/suspensions`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${member.access_token}`,
            'X-Discordia-Is-Staff': 'true',
          },
        },
      );
      expect(response.status).toBe(403);
      expect(database("SELECT status FROM users WHERE email='staff@example.test'")).toBe(
        'active',
      );
    });
  });
});

async function memberSession(): Promise<{ access_token: string; refresh_token: string }> {
  const response = await realFetch(`${base}/v1/users/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'member@example.test',
      password: 'backoffice test password',
      refresh_token_delivery: 'body',
    }),
  });
  expect(response.status).toBe(201);
  return response.json();
}

// Reset only this fixture's node-local login budget between independent groups.
async function restartGateway() {
  execFileSync('docker', ['restart', process.env.DISCORDIA_TEST_GATEWAY_CONTAINER!], {
    stdio: 'pipe',
  });
  await vi.waitFor(
    async () => {
      const ready = await realFetch(`${base!.replace(/\/api$/, '')}/readyz`);
      expect(ready.status).toBe(200);
    },
    { timeout: 10_000, interval: 200 },
  );
}
