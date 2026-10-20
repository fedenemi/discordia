import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { MemberRolesAdapter } from '../roles/memberRoles';
import { useRoleManagementMembers } from '../roles/memberRoleHooks';
import { useMemberRoleNames } from '../roles/useMemberRoleNames';
import type { MessageSearchItem } from './messageSearch';

/** Reuse the membership-authorized roster without reading role assignments or
 * inferring moderation privileges. Name filtering covers loaded pages only;
 * selecting a row yields its account UUID, not its membership incarnation.
 */
export function useMessageSearchMembers(
  serverId: string,
  adapter: MemberRolesAdapter,
  reader: ProfileNamesReader,
) {
  const roster = useRoleManagementMembers(serverId, adapter);
  const names = useMemberRoleNames(serverId, roster.members, reader, adapter);
  const options = roster.members.map((member) => {
    const name = names.names.get(member.membershipId);
    return {
      id: member.userId,
      label: name?.status === 'resolved' ? name.displayName : member.userId,
    };
  });
  return { roster, names, options };
}

const loginKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : null;
};

/** Optional names enrich only represented result IDs. A failed name lookup
 * leaves UUIDs readable; it cannot fail or authorize a message search. Scope
 * fencing hides old names immediately on server or logical-login replacement.
 */
export function useMessageSearchResultNames(
  serverId: string,
  items: readonly MessageSearchItem[],
  reader?: ProfileNamesReader,
) {
  const login = useSyncExternalStore(subscribeToSession, loginKey, () => null);
  const key = JSON.stringify(
    [...new Set(items.map((item) => item.authorId))].sort(),
  );
  const scope = useMemo(
    () => ({ serverId, login, key, reader }),
    [serverId, login, key, reader],
  );
  const [stored, store] = useState({
    scope,
    names: new Map<string, string>() as ReadonlyMap<string, string>,
  });
  useEffect(() => {
    if (!login || !reader || key === '[]') return;
    const controller = new AbortController();
    void reader(JSON.parse(key), controller.signal).then(
      (names) => {
        if (!controller.signal.aborted && loginKey() === login)
          store({ scope, names });
      },
      () => {
        /* UUID identity remains available when optional enrichment fails. */
      },
    );
    return () => controller.abort();
  }, [scope, login, key, reader]);
  return stored.scope === scope ? stored.names : new Map<string, string>();
}
