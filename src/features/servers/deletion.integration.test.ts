/// <reference types="node" />
// Real Gateway HTTP and owner workers; fixture database access is test-only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { browserSessionSupport } from '../../test/session';
import { sessionStore } from '../../lib/auth/session';
import { deleteServer, type ServerDeletionOperation } from './deletion';
import { listServers } from './servers';

const run = process.env.RUN_SERVER_DELETION_INTEGRATION === '1';
const base = process.env.VITE_API_BASE_URL;
const realFetch = globalThis.fetch;
const memberId = '00000000-0000-4000-8000-000000000002';
let cookie = '';
let memberToken: string;

function docker(...args: string[]) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function sql(owner: 'USERS' | 'SERVERS' | 'NOTIFICATIONS', command: string) {
  return docker(
    'exec',
    process.env[`DISCORDIA_TEST_${owner}_DB`]!,
    'psql',
    '--username',
    `discordia_${owner.toLowerCase()}_test_admin`,
    '--dbname',
    `discordia_${owner.toLowerCase()}_test`,
    '-tAc',
    command,
  );
}
async function request(path: string, token: string, method = 'GET', body?: unknown) {
  return realFetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Discordia-Is-Staff': 'true',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function create(
  name: string,
): Promise<{ id: string; channel: string; membership: string; name: string }> {
  const response = await request('/v1/servers', memberToken, 'POST', {
    name,
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(201);
  const result = await response.json();
  const id = result.server.id;
  return {
    id,
    name,
    membership: result.server.owner_membership_id,
    channel: sql(
      'SERVERS',
      `SELECT id FROM channels WHERE server_id='${id}' AND kind='text' LIMIT 1`,
    ),
  };
}
function seed(target: Awaited<ReturnType<typeof create>>) {
  docker(
    'exec',
    process.env.DISCORDIA_TEST_COMMUNICATIONS!,
    'python',
    '/backoffice-tests/deletion-mongo.py',
    'seed',
    target.id,
    target.channel,
  );
  sql(
    'NOTIFICATIONS',
    `INSERT INTO channel_activity(channel_id,server_id,latest_message_sequence,latest_message_at) VALUES ('${target.channel}','${target.id}',1,now()) ON CONFLICT DO NOTHING;
    INSERT INTO membership_read_scopes(membership_id,server_id,user_id,access_version,changed_at) VALUES ('${target.membership}','${target.id}','${memberId}',1,now()) ON CONFLICT DO NOTHING;
    INSERT INTO channel_reads(membership_id,channel_id,server_id,read_sequence,read_at) VALUES ('${target.membership}','${target.channel}','${target.id}',1,now()) ON CONFLICT DO NOTHING;`,
  );
}
function mongo(target: Awaited<ReturnType<typeof create>>) {
  return JSON.parse(
    docker(
      'exec',
      process.env.DISCORDIA_TEST_COMMUNICATIONS!,
      'python',
      '/backoffice-tests/deletion-mongo.py',
      'check',
      target.id,
      target.channel,
    ),
  );
}

describe.skipIf(!run)('real administrative server deletion', () => {
  beforeAll(async () => {
    browserSessionSupport();
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, options: RequestInit = {}) => {
        const headers = new Headers(options.headers);
        headers.set('Origin', 'http://localhost:5173');
        if (options.credentials === 'include' && cookie) headers.set('Cookie', cookie);
        const response = await realFetch(input, { ...options, headers });
        if (options.credentials === 'include' && response.headers.get('set-cookie'))
          cookie = response.headers.get('set-cookie')!.split(';')[0]!;
        return response;
      },
    );
    await sessionStore.start();
    await sessionStore.signIn('staff@example.test', 'backoffice test password');
    expect(sessionStore.getSnapshot().status).toBe('authenticated');
    const login = await realFetch(`${base}/v1/users/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'member@example.test',
        password: 'backoffice test password',
        refresh_token_delivery: 'body',
      }),
    });
    expect(login.status).toBe(201);
    memberToken = (await login.json()).access_token;
  });
  afterAll(async () => {
    await sessionStore.signOut();
    vi.unstubAllGlobals();
  });

  it('rejects unauthorized commands, fences immediately, and reports completed real cleanup', async () => {
    const target = await create('Delete target');
    const unrelated = await create('Keep community');
    seed(target);
    seed(unrelated);
    const ownerDenied = await request(`/v1/servers/${target.id}`, memberToken, 'DELETE', {
      confirm_server_name: target.name,
    });
    expect(ownerDenied.status).toBe(403);
    sql('USERS', "UPDATE users SET is_staff=false WHERE email='staff@example.test'");
    try {
      await expect(deleteServer(target.id, target.name)).rejects.toMatchObject({
        status: 403,
      });
    } finally {
      sql('USERS', "UPDATE users SET is_staff=true WHERE email='staff@example.test'");
    }
    await expect(deleteServer(target.id, 'Wrong name')).rejects.toMatchObject({
      status: 409,
    });
    expect(
      sql('SERVERS', `SELECT deleted_at IS NULL FROM servers WHERE id='${target.id}'`),
    ).toBe('t');
    expect(mongo(target).messages).toBe(1);
    docker('stop', process.env.DISCORDIA_TEST_BROKER!);
    let operation: ServerDeletionOperation | undefined;
    try {
      operation = await deleteServer(target.id, target.name);
      expect(operation.status).toBe('pending');
      expect(
        (await deleteServer(target.id, target.name, undefined, operation))
          .deletionEventId,
      ).toBe(operation.deletionEventId);
      expect((await request(`/v1/servers/${target.id}`, memberToken)).status).toBe(404);
      expect((await listServers('Delete target', null)).servers).toHaveLength(0);
      for (const table of ['channels', 'roles', 'memberships', 'invitations'])
        expect(
          sql('SERVERS', `SELECT count(*) FROM ${table} WHERE server_id='${target.id}'`),
        ).toBe('0');
    } finally {
      docker('start', process.env.DISCORDIA_TEST_BROKER!);
    }
    await vi.waitFor(
      async () => {
        operation = await deleteServer(target.id, target.name, undefined, operation);
        expect(operation.status).toBe('completed');
      },
      { timeout: 60000, interval: 1000 },
    );
    expect(operation!.completedAt).not.toBeNull();
    expect(
      sql(
        'SERVERS',
        `SELECT communications_acknowledged_at IS NOT NULL AND notifications_acknowledged_at IS NOT NULL FROM server_deletions WHERE server_id='${target.id}'`,
      ),
    ).toBe('t');
    expect(
      sql(
        'SERVERS',
        `SELECT count(*) FROM community_outbox WHERE event_type='servers.server_deleted.v1' AND server_id='${target.id}'`,
      ),
    ).toBe('1');
    expect(mongo(target)).toMatchObject({ messages: 0, channels: 0, purged: true });
    for (const table of ['channel_activity', 'membership_read_scopes', 'channel_reads'])
      expect(
        sql(
          'NOTIFICATIONS',
          `SELECT count(*) FROM ${table} WHERE server_id='${target.id}'`,
        ),
      ).toBe('0');
    expect(mongo(unrelated)).toMatchObject({ messages: 1, channels: 1, purged: false });
    expect(
      sql(
        'NOTIFICATIONS',
        `SELECT count(*) FROM channel_reads WHERE server_id='${unrelated.id}'`,
      ),
    ).toBe('1');
    expect((await listServers('Keep community', null)).servers[0]!.id).toBe(unrelated.id);
    await create('Browser review server');
  });
});
