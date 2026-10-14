import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ModerationAdapter } from './moderation';
import { useModerationScope } from './moderationScope';
import { useModerationMembers } from './useModerationMembers';
import { useBanMember } from './useBanMember';
import { useActiveBans } from './useActiveBans';
import { useRevokeBan } from './useRevokeBan';
import { useMemberMute } from './useMemberMute';
import type { ModerationScope, ScopeRef } from './moderationScope';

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
  bansVisible = false,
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
  const catalog = useBanCatalog(
    banScope.scope,
    banScope.ref,
    bansVisible,
    accessLost,
  );
  const mute = useMemberMute(
    banScope.scope,
    banScope.ref,
    members.replaceMute,
    accessLost,
    changed,
  );
  const actions = useSerializedModeration(
    banScope.scope,
    ban,
    catalog.revoke,
    mute,
  );
  return { members, available, bans: catalog.bans, ...actions };
}

/** All moderation commands share one dispatch gate within a logical scope.
 * UI disabling alone cannot serialize same-turn calls. Retired scopes keep their
 * own gate so a transport ignoring abort cannot block the next user's commands.
 * An unresolved intent prevents selecting or submitting the other operation.
 */
function useSerializedModeration(
  scope: ModerationScope,
  ban: ReturnType<typeof useBanMember>,
  revoke: ReturnType<typeof useRevokeBan>,
  mute: ReturnType<typeof useMemberMute>,
) {
  type Intent = 'ban' | 'revoke' | 'mute';
  const gate = useMemo(
    () => ({ busy: false, intent: null as Intent | null }),
    [scope],
  );
  useEffect(() => {
    if (!ban.selected && !revoke.selected && !mute.selected) gate.intent = null;
  }, [gate, ban.selected, revoke.selected, mute.selected]);
  const run = async (kind: Intent, action: () => Promise<void>) => {
    if (gate.busy || (gate.intent !== null && gate.intent !== kind)) return;
    gate.busy = true;
    try {
      await action();
    } finally {
      gate.busy = false;
    }
  };
  return {
    ban: {
      ...ban,
      select: (member: Parameters<typeof ban.select>[0]) => {
        if (gate.busy || (gate.intent !== null && gate.intent !== 'ban'))
          return;
        if (ban.select(member)) gate.intent = 'ban';
      },
      cancel: () => cancelModerationIntent(gate, 'ban', ban),
      submit: () => run('ban', ban.submit),
      reconcile: () => run('ban', ban.reconcile),
    },
    revoke: {
      ...revoke,
      select: (selected: Parameters<typeof revoke.select>[0]) => {
        if (gate.busy || (gate.intent !== null && gate.intent !== 'revoke'))
          return;
        if (revoke.select(selected)) gate.intent = 'revoke';
      },
      cancel: () => cancelModerationIntent(gate, 'revoke', revoke),
      submit: () => run('revoke', revoke.submit),
    },
    mute: {
      ...mute,
      select: (member: Parameters<typeof mute.select>[0]) => {
        if (gate.busy || (gate.intent !== null && gate.intent !== 'mute'))
          return;
        if (mute.select(member)) gate.intent = 'mute';
      },
      cancel: () => cancelModerationIntent(gate, 'mute', mute),
      submit: () => run('mute', mute.submit),
      reconcile: () => run('mute', mute.reconcile),
    },
  };
}

function useBanCatalog(
  scope: ModerationScope,
  ref: ScopeRef,
  visible: boolean,
  accessLost: () => void,
) {
  const bans = useActiveBans(scope, ref, visible, accessLost);
  const observed = useCallback(
    (id: string) => {
      bans.remove(id);
      void bans.refresh();
    },
    [bans.remove, bans.refresh],
  );
  const revoke = useRevokeBan(scope, ref, observed, accessLost);
  return { bans, revoke };
}

/** Cancellation releases the other operation only before a pending/uncertain write. */
function cancelModerationIntent(
  gate: { busy: boolean; intent: 'ban' | 'revoke' | 'mute' | null },
  kind: 'ban' | 'revoke' | 'mute',
  state: { cancel: () => void; busy: boolean; uncertain: boolean },
) {
  state.cancel();
  if (!gate.busy && !state.busy && !state.uncertain && gate.intent === kind)
    gate.intent = null;
}
