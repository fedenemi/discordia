import { useEffect } from 'react';
import type { MembershipAdapter } from '../servers/membership';
import { useMemberRoleAssignments } from './memberRoleAssignments';
import type { MemberRolesAdapter } from './memberRoles';
import type { RoleOrderAuthority } from './roleOrdering';
import type { ServerRole } from './roles';
import { useCurrentServerMembership } from './useCurrentServerMembership';

const unavailableAssignments: MemberRolesAdapter = {
  listMembers: async () => {
    throw new Error('Role assignments are unavailable');
  },
  readMemberRoles: async () => {
    throw new Error('Role assignments are unavailable');
  },
  assignRole: async () => {
    throw new Error('Role assignments are unavailable');
  },
  removeRole: async () => {
    throw new Error('Role assignments are unavailable');
  },
};

/** Presentation-only authority derived from complete current observations.
 * Servers repeats every membership, permission, hierarchy and grant check on
 * the mutation, so this state may disable obvious failures but never grants it. */
export function useRoleOrderAuthority({
  serverId,
  roles,
  catalogComplete,
  catalogAccessVersion,
  membership,
  assignments: assignmentsAdapter,
}: Readonly<{
  serverId: string;
  roles: readonly ServerRole[];
  catalogComplete: boolean;
  catalogAccessVersion?: string;
  membership?: MembershipAdapter;
  assignments?: MemberRolesAdapter;
}>) {
  const own = useCurrentServerMembership(serverId, membership);
  const assignments = useMemberRoleAssignments(
    serverId,
    membership && assignmentsAdapter
      ? (own.member?.membershipId ?? null)
      : null,
    assignmentsAdapter ?? unavailableAssignments,
  );
  useEffect(() => {
    if (
      assignmentsAdapter &&
      assignments.hasMore &&
      !assignments.loadingMore &&
      !assignments.error
    ) {
      void assignments.loadMore();
    }
  }, [
    assignments.error,
    assignments.hasMore,
    assignments.loadMore,
    assignments.loadingMore,
    assignmentsAdapter,
  ]);

  const compatible =
    catalogAccessVersion !== undefined &&
    assignments.accessVersion === catalogAccessVersion;
  const ready = Boolean(
    own.member &&
    assignmentsAdapter &&
    catalogComplete &&
    assignments.complete &&
    !assignments.stale &&
    compatible,
  );
  const presentation = assignments.permissionPresentation;
  const isOwner = own.member?.isOwner === true;
  const isAdministrator = presentation?.isAdministrator === true;
  const canManageRoles = Boolean(
    ready &&
    (isOwner ||
      isAdministrator ||
      presentation?.eligibility.manage_roles === true),
  );
  const assigned = new Set(assignments.assignedRoleIds);
  const strongestAssignedPosition = roles
    .filter((role) => role.hierarchyPosition > 0 && assigned.has(role.id))
    .reduce<number | null>(
      (strongest, role) =>
        strongest === null
          ? role.hierarchyPosition
          : Math.min(strongest, role.hierarchyPosition),
      null,
    );
  const authority: RoleOrderAuthority = {
    ready,
    canManageRoles,
    isOwner,
    isAdministrator,
    strongestAssignedPosition,
    effectivePermissions: presentation?.explicitGrants ?? [],
  };
  return {
    authority,
    loading: own.loading || assignments.loading || assignments.loadingMore,
    error: own.error ?? assignments.error?.message,
    refresh: async () => {
      own.retry();
      await assignments.refresh();
    },
  };
}
