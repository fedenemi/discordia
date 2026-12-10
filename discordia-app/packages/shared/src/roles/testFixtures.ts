import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import type { RoleMember, ServerRole } from './roles';

// Disposable values shared by role tests; never a production catalog or session.
export const serverId = '11111111-1111-4111-8111-111111111111';
export const otherServerId = '99999999-9999-4999-8999-999999999999';
export const roleId = '22222222-2222-4222-8222-222222222222';
export const secondRoleId = '33333333-3333-4333-8333-333333333333';
export const baseline = [
  'connect_voice',
  'create_invites',
  'send_messages',
  'speak',
  'view_channels',
] as const;
export const session: AuthenticatedSession = {
  accessToken: 'role-test-access',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '44444444-4444-4444-8444-444444444444',
    sessionId: '55555555-5555-4555-8555-555555555555',
    isStaff: false,
  },
};
export const wireRole = {
  id: roleId,
  server_id: serverId,
  name: 'Study  TEAM',
  permissions: [...baseline],
  hierarchy_position: 1,
  version: 1,
  is_default: false,
};
export const role: ServerRole = {
  id: roleId,
  serverId,
  name: wireRole.name,
  permissions: baseline,
  hierarchyPosition: 1,
  version: 1,
  isDefault: false,
};
export const secondRole: ServerRole = {
  ...role,
  id: secondRoleId,
  hierarchyPosition: 2,
};
export const defaultRole: ServerRole = { ...role, isDefault: true };
export const selectedDefault: ServerRole = { ...secondRole, isDefault: true };
export const membershipId = '00000000-0000-4000-8000-000000001175';
export const secondMembershipId = '00000000-0000-4000-8000-000000001176';
export const member: RoleMember = {
  membershipId,
  userId: '00000000-0000-4000-8000-000000000175',
};
// A new incarnation may refer to the same user; user identity is not a row key.
export const secondMember: RoleMember = {
  membershipId: secondMembershipId,
  userId: member.userId,
};
export const wireMember = {
  membership_id: membershipId,
  user_id: member.userId,
};
export const secondWireMember = {
  membership_id: secondMembershipId,
  user_id: secondMember.userId,
};
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
