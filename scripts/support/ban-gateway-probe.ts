/** Verify the real Shared transport with disposable identities via Gateway only.
 * The shell runner owns databases, test credentials and cleanup. This probe keeps
 * tokens and invitation bearers in memory and logs only assertion labels.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../../packages/shared/src/auth/gatewaySessionClient';
import {
  setActiveSession,
  clearActiveSession,
} from '../../packages/shared/src/auth/activeSession';
import { createGatewayModerationAdapter } from '../../packages/shared/src/moderation/gatewayModerationAdapter';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const client = createGatewaySessionClient({
  apiBaseUrl: origin,
  refreshTokenDelivery: 'body',
});
const adapter = createGatewayModerationAdapter({ apiBaseUrl: origin });
const signal = () => new AbortController().signal;
const sessions: AuthenticatedSession[] = [];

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

async function grant(
  serverId: string,
  owner: AuthenticatedSession,
  membershipId: string,
  permission: string,
) {
  const role = await request(
    'POST',
    `/api/v1/servers/${serverId}/roles`,
    owner,
    { name: permission },
    201,
  );
  await request(
    'PUT',
    `/api/v1/servers/${serverId}/roles/${role.id}/permissions`,
    owner,
    { version: role.version, permissions: [permission] },
  );
  await request(
    'PUT',
    `/api/v1/servers/${serverId}/members/${membershipId}/roles/${role.id}`,
    owner,
    undefined,
  );
}

async function verify() {
  for (let item = 1; item <= 4; item++)
    sessions.push(
      await client.createSession({
        email: `ban-catalog-${item}@example.test`,
        password: 'ban-catalog-test-only-password',
      }),
    );
  const [owner, target, moderator, ordinary] = sessions;
  const created = await request(
    'POST',
    '/api/v1/servers',
    owner,
    { name: 'Ban catalog acceptance', request_id: randomUUID() },
    201,
  );
  const serverId = created.server.id;
  await join(serverId, owner, target);
  const modJoin = await join(serverId, owner, moderator);
  const ordinaryJoin = await join(serverId, owner, ordinary);
  await grant(serverId, owner, modJoin.membership_id, 'ban_members');
  setActiveSession(owner);
  assert.equal(
    (await adapter.listBans(serverId, null, signal())).bans.length,
    0,
  );
  const ban = await adapter.ban(
    serverId,
    {
      userId: target.identity.userId,
      requestId: randomUUID(),
      reason: 'Runtime fixture',
    },
    signal(),
  );
  const catalog = await adapter.listBans(serverId, null, signal());
  assert.equal(catalog.bans[0].id, ban.id);
  assert.ok((await adapter.names([ban.userId], signal())).get(ban.userId));
  assert.equal(
    (await adapter.names(['00000000-0000-4000-8000-000000009999'], signal()))
      .size,
    0,
  );
  setActiveSession(ordinary);
  await assert.rejects(adapter.listBans(serverId, null, signal()), {
    code: 'forbidden',
  });
  await assert.rejects(adapter.revokeBan(serverId, ban.id, signal()), {
    code: 'forbidden',
  });
  setActiveSession(moderator);
  assert.equal(
    (await adapter.listBans(serverId, null, signal())).bans[0].id,
    ban.id,
  );
  const revoked = await adapter.revokeBan(serverId, ban.id, signal());
  assert.equal(revoked.revokedBy, moderator.identity.userId);
  setActiveSession(owner);
  assert.equal(
    (await adapter.revokeBan(serverId, ban.id, signal())).revokedBy,
    moderator.identity.userId,
  );
  assert.equal(
    (await adapter.listBans(serverId, null, signal())).bans.length,
    0,
  );
  const roster = await adapter.list(serverId, null, signal());
  assert.ok(
    !roster.members.some((member) => member.userId === target.identity.userId),
  );
  await join(serverId, owner, target);
  const replacement = await adapter.ban(
    serverId,
    { userId: target.identity.userId, requestId: randomUUID(), reason: null },
    signal(),
  );
  await adapter.revokeBan(serverId, ban.id, signal());
  assert.equal(
    (await adapter.listBans(serverId, null, signal())).bans[0].id,
    replacement.id,
  );
  await grant(serverId, owner, ordinaryJoin.membership_id, 'administrator');
  setActiveSession(ordinary);
  assert.equal(
    (await adapter.listBans(serverId, null, signal())).bans[0].id,
    replacement.id,
  );
  assert.equal(
    (await adapter.revokeBan(serverId, replacement.id, signal())).revokedBy,
    ordinary.identity.userId,
  );
  console.log(
    'Real Gateway: empty/list/names, ban-only authority, ordinary denial, cross-moderator replay, no automatic membership, invitation rejoin and replacement-ban isolation passed.',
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
  console.error(error);
  process.exitCode = 1;
});
