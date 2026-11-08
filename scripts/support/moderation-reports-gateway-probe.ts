/** Exercise the production App adapters through real Gateway, Servers and
 * Communications. The shell owner creates disposable accounts and infrastructure;
 * this probe keeps sessions, invitation tokens and message content in memory.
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
import { createGatewayChannelMessagesAdapter } from '../../packages/shared/src/messages/gatewayChannelMessagesAdapter';
import { createGatewayModerationAdapter } from '../../packages/shared/src/moderation/gatewayModerationAdapter';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const sessions: AuthenticatedSession[] = [];
const sessionClient = createGatewaySessionClient({
  apiBaseUrl: origin,
  refreshTokenDelivery: 'body',
});
const moderation = createGatewayModerationAdapter({ apiBaseUrl: origin });
const signal = () => new AbortController().signal;

async function request(
  method: string,
  path: string,
  session: AuthenticatedSession,
  body?: unknown,
  expected = 200,
): Promise<any> {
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

async function grantModerator(
  serverId: string,
  owner: AuthenticatedSession,
  membershipId: string,
) {
  const role = await request(
    'POST',
    `/api/v1/servers/${serverId}/roles`,
    owner,
    { name: 'Report reviewer' },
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

async function createMessage(
  author: AuthenticatedSession,
  serverId: string,
  channelId: string,
) {
  setActiveSession(author);
  const messages = createGatewayChannelMessagesAdapter(
    origin,
    (url, accessToken) =>
      new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${accessToken}`]),
  );
  const errors: unknown[] = [];
  const connection = await messages.connect(
    { serverId, channelId },
    {
      onStatus() {},
      onMessage() {},
      onError(error) {
        errors.push(error);
      },
    },
  );
  const message = await connection.send({
    serverId,
    channelId,
    clientMessageId: randomUUID(),
    content: 'Disposable report integration fixture',
  });
  connection.close();
  assert.deepEqual(errors, []);
  return message;
}

async function verify() {
  for (let item = 1; item <= 4; item++)
    sessions.push(
      await sessionClient.createSession({
        email: `moderation-report-app-${item}@example.test`,
        password: 'moderation-report-app-test-only-password',
      }),
    );
  const [owner, author, reporter, reviewer] = sessions;
  const created = await request(
    'POST',
    '/api/v1/servers',
    owner,
    { name: 'Moderation reports acceptance', request_id: randomUUID() },
    201,
  );
  const serverId = created.server.id as string;
  const channelId = created.channels.find(
    (channel: any) => channel.kind === 'text',
  ).id as string;
  await join(serverId, owner, author);
  await join(serverId, owner, reporter);
  const reviewerMembership = await join(serverId, owner, reviewer);
  await grantModerator(serverId, owner, reviewerMembership.membership_id);
  const message = await createMessage(author, serverId, channelId);

  setActiveSession(reporter);
  const messageCommand = {
    requestId: randomUUID(),
    target: { type: 'message' as const, channelId, messageId: message.id },
    reason: 'Message report integration fixture',
  };
  const messageReport = await moderation.createReport!(
    serverId,
    messageCommand,
    signal(),
  );
  assert.equal(
    (await moderation.createReport!(serverId, messageCommand, signal())).id,
    messageReport.id,
  );
  await assert.rejects(
    moderation.createReport!(
      serverId,
      { ...messageCommand, requestId: randomUUID() },
      signal(),
    ),
    { code: 'report_already_pending' },
  );
  const userReport = await moderation.createReport!(
    serverId,
    {
      requestId: randomUUID(),
      target: { type: 'user', userId: author.identity.userId },
      reason: 'User report integration fixture',
    },
    signal(),
  );
  await assert.rejects(moderation.listReports!(serverId, null, signal()), {
    code: 'forbidden',
  });

  setActiveSession(reviewer);
  const page = await moderation.listReports!(serverId, null, signal());
  assert.deepEqual(
    new Set(page.reports.map((report) => report.id)),
    new Set([messageReport.id, userReport.id]),
  );
  const names = await moderation.names(
    [reporter.identity.userId, author.identity.userId],
    signal(),
  );
  assert.equal(names.size, 2);
  assert.equal(
    (
      await moderation.resolveReport!(
        serverId,
        messageReport.id,
        'reviewed',
        signal(),
      )
    ).status,
    'reviewed',
  );
  assert.equal(
    (
      await moderation.resolveReport!(
        serverId,
        userReport.id,
        'dismissed',
        signal(),
      )
    ).status,
    'dismissed',
  );
  assert.deepEqual(
    (await moderation.listReports!(serverId, null, signal())).reports,
    [],
  );
  console.log(
    'Real Gateway: message/user creation, Communications validation, retry identity, duplicate denial, moderator paging, names, review and dismissal passed.',
  );
}

async function main() {
  try {
    await verify();
  } finally {
    clearActiveSession();
    for (const session of sessions)
      await sessionClient.revokeCurrentSession(session.refreshToken);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
