import { useEffect, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type {
  MembershipAdapter,
  ServerMembership,
} from '../servers/membership';
import type { MemberRolesAdapter } from './memberRoles';
import { useMemberRoleAssignments } from './memberRoleAssignments';
import { useRoleCatalog } from './hooks';
import type { RolesAdapter } from './roles';

const sessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : '';
};

/** Resolve only the caller's membership; scope changes hide old identities immediately. */
function useOwnMembership(serverId: string, adapter: MembershipAdapter) {
  const login = useSyncExternalStore(subscribeToSession, sessionKey, () => '');
  const key = `${login}:${serverId}`;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    adapter: MembershipAdapter;
    member?: ServerMembership;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    if (login)
      void adapter
        .current(serverId, controller.signal)
        .then((member) => {
          if (!controller.signal.aborted && sessionKey() === login)
            setState({ key, adapter, member: member ?? undefined });
        })
        .catch(() => {
          if (!controller.signal.aborted && sessionKey() === login)
            setState({
              key,
              adapter,
              error: 'No pudimos consultar tu membresía.',
            });
        });
    return () => controller.abort();
  }, [adapter, key, login, revision, serverId]);
  return {
    member:
      state?.key === key && state.adapter === adapter
        ? state.member
        : undefined,
    error:
      state?.key === key && state.adapter === adapter ? state.error : undefined,
    loading: !!login && (state?.key !== key || state.adapter !== adapter),
    retry: () => {
      setState(undefined);
      setRevision((value) => value + 1);
    },
  };
}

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
  const own = useOwnMembership(serverId, membership);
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
