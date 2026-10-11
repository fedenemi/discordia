import { useCallback, useState } from 'react';
import type { ModerationAdapter } from './moderation';
import { useModerationScope } from './moderationScope';
import { useModerationMembers } from './useModerationMembers';
import { useBanMember } from './useBanMember';

/** Compose the current roster and one ban intent. Refresh is an observation after
 * the write, never its success criterion. Denied roster reads retire protected
 * content immediately; availability returns after a capability or login scope
 * transition, or after reopening server detail with a new owner.
 */
export function useServerModeration(
  serverId: string,
  adapter: ModerationAdapter,
  enabled: boolean,
  refreshNavigation: () => void,
) {
  const [denied, setDenied] = useState<object | null>(null);
  const scope = useModerationScope(serverId, adapter, enabled);
  const accessLost = useCallback(() => {
    setDenied(scope.scope);
    refreshNavigation();
  }, [refreshNavigation, scope.scope]);
  const members = useModerationMembers(scope.scope, scope.ref, accessLost);
  const observed = useCallback(
    (userId: string, active: boolean) => {
      if (active) members.remove(userId);
      void members.refresh();
      refreshNavigation();
    },
    [members.refresh, members.remove, refreshNavigation],
  );
  const changed = useCallback(() => {
    void members.refresh();
    refreshNavigation();
  }, [members.refresh, refreshNavigation]);
  const available = enabled && denied !== scope.scope;
  const banScope = useModerationScope(serverId, adapter, available);
  const ban = useBanMember(banScope.scope, banScope.ref, observed, changed);
  return { members, ban, available };
}
