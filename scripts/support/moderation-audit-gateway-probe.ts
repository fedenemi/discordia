/** Verify the production audit adapter with disposable identities through Gateway.
 * The shell runner owns databases, credentials and cleanup. Tokens stay in memory;
 * this probe logs only the final assertion summary.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  clearActiveSession,
  setActiveSession,
} from '../../packages/shared/src/auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../../packages/shared/src/auth/gatewaySessionClient';
import { createGatewayModerationAdapter } from '../../packages/shared/src/moderation/gatewayModerationAdapter';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const client = createGatewaySessionClient({
  apiBaseUrl: origin,
  refreshTokenDelivery: 'body',
});
const adapter = createGatewayModerationAdapter({ apiBaseUrl: origin });
const sessions: AuthenticatedSession[] = [];
const signal = () => new AbortController().signal;

async function request(
  method: string,
  path: string,
  session: AuthenticatedSession,
  body?: unknown,
  expected = 200,
) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, expected, `${method} ${path} status`);
  return response.status === 204 ? null : response.json();
}

async function join(
  serverId: string,
  owner: AuthenticatedSession,
  member: AuthenticatedSession,
) {
  const invitation = await request(
    'POST',
    `/api/v1/servers/${serverId}/invitations`,
    owner,
    {},
    201,
  );
  const token = new URLSearchParams(
    new URL(invitation.invite_url).hash.slice(1),
  ).get('token');
  assert.ok(token);
  return request(
    'POST',
    '/api/v1/servers/invitations/redeem',
    member,
    { token },
    201,
  );
}

async function grantBanAuthority(
  serverId: string,
  owner: AuthenticatedSession,
  membershipId: string,
) {
  const role = await request(
    'POST',
    `/api/v1/servers/${serverId}/roles`,
    owner,
    { name: 'Audit moderator' },
    201,
  );
  await request(
    'PUT',
    `/api/v1/servers/${serverId}/roles/${role.id}/permissions`,
    owner,
    { version: role.version, permissions: ['ban_members'] },
  );
  await request(
    'PUT',
    `/api/v1/servers/${serverId}/members/${membershipId}/roles/${role.id}`,
    owner,
  );
}

async function verify() {
  for (let item = 1; item <= 4; item++)
    sessions.push(
      await client.createSession({
        email: `moderation-audit-${item}@example.test`,
        password: 'moderation-audit-test-only-password',
      }),
    );
  const [owner, target, moderator, ordinary] = sessions;
  const created = await request(
    'POST',
    '/api/v1/servers',
    owner,
    { name: 'Moderation audit acceptance', request_id: randomUUID() },
    201,
  );
  const serverId = created.server.id;
  const targetJoin = await join(serverId, owner, target);
  const moderatorJoin = await join(serverId, owner, moderator);
  await join(serverId, owner, ordinary);
  await grantBanAuthority(serverId, owner, moderatorJoin.membership_id);

  setActiveSession(owner);
  const mute = await adapter.applyMute(
    serverId,
    {
      membershipId: targetJoin.membership_id,
      requestId: randomUUID(),
      expiresAt: '2099-01-01T00:00:00Z',
      reason: null,
    },
    signal(),
  );
  await adapter.revokeMute(
    serverId,
    targetJoin.membership_id,
    mute.id,
    signal(),
  );
  const ban = await adapter.ban(
    serverId,
    { userId: target.identity.userId, requestId: randomUUID(), reason: null },
    signal(),
  );

  setActiveSession(moderator);
  const beforeRevocation = await adapter.listAudit(serverId, null, signal());
  assert.deepEqual(
    beforeRevocation.entries.map((entry) => entry.action),
    ['user_banned', 'member_mute_revoked', 'member_muted'],
  );
  await adapter.revokeBan(serverId, ban.id, signal());
  const page = await adapter.listAudit(serverId, null, signal());
  assert.deepEqual(
    page.entries.map((entry) => entry.action),
    ['user_ban_revoked', 'user_banned', 'member_mute_revoked', 'member_muted'],
  );
  assert.ok(
    (
      await adapter.names(
        [moderator.identity.userId, target.identity.userId],
        signal(),
      )
    ).size === 2,
  );

  setActiveSession(ordinary);
  await assert.rejects(adapter.listAudit(serverId, null, signal()), {
    code: 'forbidden',
  });
  console.log(
    'Real App adapter → Gateway → Users/Servers: audit actions, names, ordering and denial passed.',
  );
}

async function main() {
  try {
    await verify();
  } finally {
    clearActiveSession();
    for (const session of sessions)
      await client.revokeCurrentSession(session.refreshToken);
  }
}

void main().catch((error) => {
  console.error(
    'Moderation audit assertion failed:',
    error instanceof Error ? error.name : 'UnknownError',
  );
  process.exitCode = 1;
});
