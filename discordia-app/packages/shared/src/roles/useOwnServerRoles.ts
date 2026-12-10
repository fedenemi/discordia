import { useEffect } from 'react';
import type { MembershipAdapter } from '../servers/membership';
import type { MemberRolesAdapter } from './memberRoles';
import { useMemberRoleAssignments } from './memberRoleAssignments';
import { useRoleCatalog } from './hooks';
import type { RolesAdapter } from './roles';
import { useCurrentServerMembership } from './useCurrentServerMembership';

/** Both catalogs and assignments must finish their current compatible page chain. */
function useRolePagesToCompletion({
  hasMore,
  loadingMore,
  error,
  loadMore,
}: {
  hasMore: boolean;
  loadingMore: boolean;
  error?: unknown;
  loadMore: () => Promise<void>;
}) {
  useEffect(() => {
    if (hasMore && !loadingMore && !error) void loadMore();
  }, [hasMore, loadingMore, error, loadMore]);
}

/** Read-only composition of existing membership, assignment and role-catalog owners.
 * Only explicit compatible assignment pages supply roles. Default markers never
 * manufacture assignments, and these display names never grant management access.
 */
export function useOwnServerRoles(
  serverId: string,
  membership: MembershipAdapter,
  adapter: RolesAdapter & MemberRolesAdapter,
) {
  const own = useCurrentServerMembership(serverId, membership);
  const assignments = useMemberRoleAssignments(
    serverId,
    own.member?.membershipId ?? null,
    adapter,
  );
  const catalog = useRoleCatalog(serverId, adapter);
  useRolePagesToCompletion(assignments);
  useRolePagesToCompletion(catalog);
  const complete =
    !!own.member &&
    assignments.complete &&
    catalog.complete &&
    !assignments.stale;
  const roles = complete
    ? assignments.assignedRoleIds.map((id) => ({
        id,
        name:
          catalog.roles.find((role) => role.id === id)?.name ??
          'Rol no disponible',
      }))
    : [];
  return {
    roles,
    isOwner: own.member?.isOwner ?? false,
    loading:
      own.loading ||
      assignments.loading ||
      assignments.loadingMore ||
      catalog.loading ||
      catalog.loadingMore,
    complete,
    error: own.error ?? assignments.error?.message ?? catalog.error?.message,
    retry: () => {
      own.retry();
      void assignments.refresh();
      void catalog.refresh();
    },
  };
}
