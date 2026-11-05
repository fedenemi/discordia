import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ModerationAdapter, ModerationMember } from './moderation';
import { useModerationScope } from './moderationScope';
import { useModerationMembers } from './useModerationMembers';
import { useBanMember } from './useBanMember';
import { useActiveBans } from './useActiveBans';
import { useRevokeBan } from './useRevokeBan';
import { useMemberMute } from './useMemberMute';
import { useKickMember } from './useKickMember';
import type { ModerationScope, ScopeRef } from './moderationScope';

/** Compose the current roster and serialized moderation intents. Refresh is an observation after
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
  const available = enabled && denied !== scope.scope;
  const commands = useModerationScope(serverId, adapter, available);
  const actions = useModerationOperations(
    commands.scope,
    commands.ref,
    members,
    refreshNavigation,
    bansVisible,
    accessLost,
  );
  return { members, available, ...actions };
}

/** Keep post-commit roster observations separate from command acknowledgements.
 * Ban removes the user's membership; expulsion removes only the captured ID so
 * an already observed rejoin is not erased by an older acknowledgement.
 */
function useModerationOperations(
  scope: ModerationScope,
  ref: ScopeRef,
  members: ReturnType<typeof useModerationMembers>,
  refreshNavigation: () => void,
  bansVisible: boolean,
  accessLost: () => void,
) {
  const changed = useCallback(() => {
    void members.refresh();
    refreshNavigation();
  }, [members.refresh, refreshNavigation]);
  const observed = useCallback(
    (userId: string, active: boolean) => {
      if (active) members.remove(userId);
      changed();
    },
    [members.remove, changed],
  );
  const kicked = useCallback(
    (member: ModerationMember) => {
      members.remove(member.userId, member.membershipId);
      changed();
    },
    [members.remove, changed],
  );
  const ban = useBanMember(scope, ref, observed, changed);
  const kick = useKickMember(scope, ref, kicked, changed);
  const catalog = useBanCatalog(scope, ref, bansVisible, accessLost);
  const mute = useMemberMute(
    scope,
    ref,
    members.replaceMute,
    accessLost,
    changed,
  );
  return {
    bans: catalog.bans,
    ...useSerializedModeration(scope, ban, catalog.revoke, mute, kick),
  };
}

/** All moderation commands share one dispatch gate within a logical scope.
 * UI disabling alone cannot serialize same-turn calls. Retired scopes keep their
 * own gate so a transport ignoring abort cannot block the next user's commands.
 * An unresolved intent prevents selecting or submitting the other operation.
 */
type Intent = 'ban' | 'revoke' | 'mute' | 'kick';
type Gate = { busy: boolean; intent: Intent | null };

function useSerializedModeration(
  scope: ModerationScope,
  ban: ReturnType<typeof useBanMember>,
  revoke: ReturnType<typeof useRevokeBan>,
  mute: ReturnType<typeof useMemberMute>,
  kick: ReturnType<typeof useKickMember>,
) {
  const gate = useMemo<Gate>(() => ({ busy: false, intent: null }), [scope]);
  useEffect(() => {
    if (!ban.selected && !revoke.selected && !mute.selected && !kick.selected)
      gate.intent = null;
  }, [gate, ban.selected, revoke.selected, mute.selected, kick.selected]);
  return {
    ban: {
      ...ban,
      ...serializedIntent(gate, 'ban', ban),
      reconcile: () => runModerationIntent(gate, 'ban', ban.reconcile),
    },
    revoke: { ...revoke, ...serializedIntent(gate, 'revoke', revoke) },
    mute: {
      ...mute,
      ...serializedIntent(gate, 'mute', mute),
      reconcile: () => runModerationIntent(gate, 'mute', mute.reconcile),
    },
    kick: { ...kick, ...serializedIntent(gate, 'kick', kick) },
  };
}

/** Guard imperative calls as well as disabled controls, including same-turn calls.
 * Selection reserves one command kind. Cancel releases it only before a pending
 * or uncertain write; otherwise a different command could replace frozen intent.
 */
function serializedIntent<T>(
  gate: Gate,
  kind: Intent,
  state: {
    select: (value: T) => boolean | void;
    cancel: () => void;
    submit: () => Promise<void>;
    busy: boolean;
    uncertain: boolean;
  },
) {
  return {
    select: (value: T) => {
      if (gate.busy || (gate.intent !== null && gate.intent !== kind)) return;
      if (state.select(value)) gate.intent = kind;
    },
    cancel: () => cancelModerationIntent(gate, kind, state),
    submit: () => runModerationIntent(gate, kind, state.submit),
  };
}

async function runModerationIntent(
  gate: Gate,
  kind: Intent,
  action: () => Promise<void>,
) {
  if (gate.busy || (gate.intent !== null && gate.intent !== kind)) return;
  gate.busy = true;
  try {
    await action();
  } finally {
    gate.busy = false;
  }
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
  gate: Gate,
  kind: Intent,
  state: { cancel: () => void; busy: boolean; uncertain: boolean },
) {
  state.cancel();
  if (!gate.busy && !state.busy && !state.uncertain && gate.intent === kind)
    gate.intent = null;
}
