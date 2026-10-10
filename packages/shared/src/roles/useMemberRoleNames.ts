import { useMemo, useRef } from 'react';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { MemberRolesAdapter, ServerMemberRef } from './memberRoles';
import { useMemberScope } from './memberRoleScope';
import type { MemberRoleName, MemberRoleNames } from './memberRoleNames.types';
import { emptyNameState, memberKey } from './memberRoleNames.utils';
import { useAutomaticMemberRoleNameReads } from './useAutomaticMemberRoleNameReads';
import { useMemberRoleNameRuntime } from './useMemberRoleNameRuntime';
import { useMemberRoleNameRetry } from './useMemberRoleNameRetry';

export type { MemberRoleName, MemberRoleNames } from './memberRoleNames.types';

function useNameScopeVersion(
  serverVersion: number,
  reader: ProfileNamesReader,
): number {
  const identity = useRef({ serverVersion, reader, version: 0 });
  if (
    identity.current.serverVersion !== serverVersion ||
    identity.current.reader !== reader
  ) {
    identity.current = {
      serverVersion,
      reader,
      version: identity.current.version + 1,
    };
  }
  return identity.current.version;
}

function visibleNames(
  members: readonly ServerMemberRef[],
  stored: ReturnType<typeof emptyNameState>,
  scopeVersion: number,
  hasSession: boolean,
) {
  const current =
    stored.scopeVersion === scopeVersion
      ? stored
      : emptyNameState(scopeVersion);
  const names = new Map<string, MemberRoleName>();
  if (hasSession) {
    for (const member of members) {
      const name = current.names.get(member.membershipId);
      names.set(member.membershipId, name ?? { status: 'loading' });
    }
  }
  return { names, loading: hasSession && current.loading };
}

/** Resolve names only for displayed membership incarnations; role changes keep
 * membership IDs as their authority and require a resolved display name.
 */
export function useMemberRoleNames(
  serverId: string,
  members: readonly ServerMemberRef[],
  reader: ProfileNamesReader,
  adapter: MemberRolesAdapter,
): MemberRoleNames {
  const scope = useMemberScope(serverId, null, adapter);
  const scopeVersion = useNameScopeVersion(scope.version, reader);
  const currentMembersKey = memberKey(members);
  const { runtime, stored } = useMemberRoleNameRuntime(
    scopeVersion,
    currentMembersKey,
    members,
  );
  useAutomaticMemberRoleNameReads(
    scopeVersion,
    currentMembersKey,
    members,
    reader,
    scope.scopeRef,
    runtime,
  );
  const retryContext = useMemo(
    () => ({ scopeVersion, scopeRef: scope.scopeRef, reader, runtime }),
    [reader, runtime, scope.scopeRef, scopeVersion],
  );
  const retry = useMemberRoleNameRetry(retryContext);
  const current = visibleNames(
    members,
    stored,
    scopeVersion,
    scope.scopeRef.current.sessionKey !== null,
  );
  return { names: current.names, loading: current.loading, retry };
}
