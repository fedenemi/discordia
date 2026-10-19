import type {
  MemberRoleName,
  ServerRole,
  useMemberRoleAssignments,
} from '@discordia/shared';

/** Share one presentation guard across member-first and role-first assignment.
 * A resolved name identifies the selected membership for the person, while a
 * fresh, complete assignment read enables commands. Servers reauthorizes each
 * mutation; this observation does not grant access or replace backend checks.
 */
export function canChangeMemberRole(
  assignments: ReturnType<typeof useMemberRoleAssignments>,
  membershipId: string | null,
  name: MemberRoleName | undefined,
  role: ServerRole | undefined,
): boolean {
  return Boolean(
    name?.status === 'resolved' &&
    role &&
    assignments.membershipId === membershipId &&
    assignments.loaded &&
    assignments.complete &&
    !assignments.stale &&
    !assignments.busy &&
    !assignments.error &&
    !assignments.refreshError,
  );
}
