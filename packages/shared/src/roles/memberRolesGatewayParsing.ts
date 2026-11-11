import {
  ROLE_PERMISSION_READ_VALUES,
  RoleError,
  type RoleMember,
  type RolePermission,
} from './roles';
import {
  isAccessVersion,
  isMemberRoleCursor,
  type MemberPermissionPresentation,
  type MemberRoleChangeResult,
  type MemberRolePage,
  type ServerMemberPage,
} from './memberRoles';

const PAGE_SIZE = 50;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const ELIGIBILITY_PERMISSIONS: readonly Exclude<
  RolePermission,
  'administrator'
>[] = [
  'ban_members',
  'connect_voice',
  'create_invites',
  'manage_channels',
  'manage_messages',
  'manage_roles',
  'send_messages',
  'speak',
  'view_channels',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function isPermission(value: unknown): value is RolePermission {
  return ROLE_PERMISSION_READ_VALUES.includes(value as RolePermission);
}

function invalidResponse(): never {
  throw new RoleError('unexpected_response');
}

function isValidPermissions(value: unknown): value is RolePermission[] {
  if (!Array.isArray(value) || !value.every(isPermission)) return false;
  return value.every(
    (permission, index) =>
      value.indexOf(permission) === index &&
      (index === 0 || value[index - 1] < permission),
  );
}
/** Reject impossible UTC calendar dates instead of normalizing them; retain the service's original timestamp text. */
function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|\+00:00)$/.exec(
      value,
    );
  if (!parts) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] =
    parts;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day >= 1 && day <= monthLengths[month - 1];
}

function isRestrictedPermission(
  value: unknown,
): value is 'send_messages' | 'speak' {
  return value === 'send_messages' || value === 'speak';
}

function isSortedUniqueRestrictedPermissions(
  value: unknown,
): value is ('send_messages' | 'speak')[] {
  return (
    Array.isArray(value) &&
    value.every(isRestrictedPermission) &&
    value.every(
      (permission, index) => index === 0 || value[index - 1] < permission,
    )
  );
}

function parseEligibility(
  value: unknown,
): MemberPermissionPresentation['eligibility'] {
  if (!isRecord(value)) return invalidResponse();
  const eligibility = {} as Record<
    Exclude<RolePermission, 'administrator'>,
    boolean
  >;
  for (const permission of ELIGIBILITY_PERMISSIONS) {
    if (typeof value[permission] !== 'boolean') return invalidResponse();
    eligibility[permission] = value[permission] as boolean;
  }
  for (const permission of ['add_reactions', 'mention_everyone'] as const) {
    if (permission in value) {
      if (typeof value[permission] !== 'boolean') return invalidResponse();
      eligibility[permission] = value[permission];
    }
  }
  return eligibility;
}

/** Project Servers' allowlisted presentation fields; these observations never authorize a client request. */
function parseMemberPermissionPresentation(
  value: unknown,
): MemberPermissionPresentation {
  if (
    !isRecord(value) ||
    value.scope !== 'server' ||
    !isValidPermissions(value.explicit_grants) ||
    typeof value.is_owner !== 'boolean' ||
    typeof value.is_administrator !== 'boolean' ||
    !isSortedUniqueRestrictedPermissions(value.restricted_permissions) ||
    !(
      value.mute_expires_at === null || isUtcTimestamp(value.mute_expires_at)
    ) ||
    !isUtcTimestamp(value.evaluated_at)
  ) {
    return invalidResponse();
  }
  const eligibility = parseEligibility(value.eligibility);
  return {
    scope: 'server',
    explicitGrants: [...value.explicit_grants],
    isOwner: value.is_owner,
    isAdministrator: value.is_administrator,
    eligibility,
    restrictedPermissions: [...value.restricted_permissions],
    muteExpiresAt: value.mute_expires_at,
    evaluatedAt: value.evaluated_at,
  };
}

function isSortedUniqueRoleIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= PAGE_SIZE &&
    value.every(isCanonicalUuid) &&
    value.every((roleId, index) => index === 0 || value[index - 1] < roleId)
  );
}

/** Project only approved member references and reject foreign servers or duplicate current identities. */
export function parseServerMemberPage(
  value: unknown,
  requestedServerId: string,
): ServerMemberPage {
  if (
    !isRecord(value) ||
    !isCanonicalUuid(value.server_id) ||
    value.server_id !== requestedServerId ||
    !isAccessVersion(value.access_version) ||
    !Array.isArray(value.members) ||
    value.members.length > PAGE_SIZE ||
    !isMemberRoleCursor(value.next_cursor)
  ) {
    return invalidResponse();
  }
  const members: RoleMember[] = value.members.map((member) => {
    if (
      !isRecord(member) ||
      !isCanonicalUuid(member.membership_id) ||
      !isCanonicalUuid(member.user_id)
    ) {
      return invalidResponse();
    }
    return { membershipId: member.membership_id, userId: member.user_id };
  });
  if (
    new Set(members.map((member) => member.membershipId)).size !==
      members.length ||
    new Set(members.map((member) => member.userId)).size !== members.length
  ) {
    return invalidResponse();
  }
  return {
    serverId: value.server_id,
    accessVersion: value.access_version,
    members,
    nextCursor: value.next_cursor,
  };
}

/** Preserve the exact server access revision and copy checked membership data without deriving grants locally. */
export function parseMemberRolePage(
  value: unknown,
  requestedServerId: string,
  requestedMembershipId: string,
): MemberRolePage {
  if (
    !isRecord(value) ||
    !isCanonicalUuid(value.server_id) ||
    value.server_id !== requestedServerId ||
    !isCanonicalUuid(value.membership_id) ||
    value.membership_id !== requestedMembershipId ||
    !isCanonicalUuid(value.user_id) ||
    !isAccessVersion(value.access_version) ||
    !isMemberRoleCursor(value.next_cursor)
  ) {
    return invalidResponse();
  }
  const assignedRoleIds = value.assigned_role_ids;
  if (!isSortedUniqueRoleIds(assignedRoleIds)) return invalidResponse();
  return {
    serverId: value.server_id,
    membershipId: value.membership_id,
    userId: value.user_id,
    accessVersion: value.access_version,
    assignedRoleIds: [...assignedRoleIds],
    permissionPresentation: parseMemberPermissionPresentation(
      value.permission_presentation,
    ),
    nextCursor: value.next_cursor,
  };
}

/** This numeric acknowledgement carries server access_version, not role-row version; reject unsafe values before stringifying. */
export function parseMemberRoleChangeResult(
  value: unknown,
  serverId: string,
  membershipId: string,
  roleId: string,
  assigned: boolean,
): MemberRoleChangeResult {
  if (
    !isRecord(value) ||
    !isCanonicalUuid(value.server_id) ||
    value.server_id !== serverId ||
    !isCanonicalUuid(value.membership_id) ||
    value.membership_id !== membershipId ||
    !isCanonicalUuid(value.role_id) ||
    value.role_id !== roleId ||
    value.assigned !== assigned ||
    typeof value.access_version !== 'number' ||
    !Number.isSafeInteger(value.access_version) ||
    value.access_version < 1
  ) {
    return invalidResponse();
  }
  return {
    serverId: value.server_id,
    membershipId: value.membership_id,
    roleId: value.role_id,
    assigned,
    accessVersion: String(value.access_version),
  };
}
