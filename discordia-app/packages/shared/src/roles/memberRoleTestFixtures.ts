import type {
  MemberPermissionPresentation,
  MemberRoleChangeResult,
  MemberRolePage,
  MemberRolesAdapter,
  ServerMemberPage,
} from './memberRoles';
import { vi } from 'vitest';
import { baseline, roleId, serverId, session } from './testFixtures';

// Disposable incarnation references; user identity alone cannot select a member.
export const membershipId = '66666666-6666-4666-8666-666666666666';
export const otherMembershipId = '77777777-7777-4777-8777-777777777777';
export const targetUserId = '88888888-8888-4888-8888-888888888888';
export const cursor = 'opaque.cursor/+?=&';
export const eligibility = {
  ban_members: false,
  connect_voice: true,
  create_invites: true,
  manage_channels: false,
  manage_messages: false,
  manage_roles: false,
  send_messages: true,
  speak: true,
  view_channels: true,
};
export const presentation: MemberPermissionPresentation = {
  scope: 'server',
  explicitGrants: baseline,
  isOwner: false,
  isAdministrator: false,
  eligibility,
  restrictedPermissions: [],
  muteExpiresAt: null,
  evaluatedAt: '2026-10-08T12:00:00.123456Z',
};
export const memberPage: ServerMemberPage = {
  serverId,
  accessVersion: '1',
  members: [{ membershipId, userId: targetUserId }],
  nextCursor: null,
};
export const assignmentPage: MemberRolePage = {
  serverId,
  membershipId,
  userId: targetUserId,
  accessVersion: '1',
  assignedRoleIds: [roleId],
  permissionPresentation: presentation,
  nextCursor: null,
};
export const change: MemberRoleChangeResult = {
  serverId,
  membershipId,
  roleId,
  assigned: true,
  accessVersion: '2',
};
export const wirePresentation = {
  scope: presentation.scope,
  explicit_grants: [...presentation.explicitGrants],
  is_owner: presentation.isOwner,
  is_administrator: presentation.isAdministrator,
  eligibility: { ...eligibility },
  restricted_permissions: [],
  mute_expires_at: presentation.muteExpiresAt,
  evaluated_at: presentation.evaluatedAt,
};
export const wireMembers = {
  server_id: serverId,
  access_version: '1',
  members: [{ membership_id: membershipId, user_id: targetUserId }],
  next_cursor: null,
};
export const wireAssignments = {
  server_id: serverId,
  membership_id: membershipId,
  user_id: targetUserId,
  access_version: '1',
  assigned_role_ids: [roleId],
  permission_presentation: wirePresentation,
  next_cursor: null,
};
export const wireChange = {
  server_id: serverId,
  membership_id: membershipId,
  role_id: roleId,
  assigned: true,
  access_version: 2,
};
export function memberAdapter(): MemberRolesAdapter {
  return {
    listMembers: vi.fn(async () => memberPage),
    readMemberRoles: vi.fn(async () => assignmentPage),
    assignRole: vi.fn(async () => change),
    removeRole: vi.fn(async () => ({ ...change, assigned: false })),
  };
}
export const renewedSession = { ...session, accessToken: 'renewed-role-test' };
