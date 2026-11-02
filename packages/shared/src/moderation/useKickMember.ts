import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveSession } from '../auth/activeSession';
import { moderationError, type ModerationMember } from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type KickState = Readonly<{
  scope: ModerationScope;
  selected: ModerationMember | null;
  busy: boolean;
  uncertain: boolean;
  error: string;
  notice: string;
}>;
const empty = (scope: ModerationScope): KickState => ({
  scope,
  selected: null,
  busy: false,
  uncertain: false,
  error: '',
  notice: '',
});
type Operation = {
  scope: ModerationScope;
  ref: ScopeRef;
  state: { current: KickState };
  pending: { current: AbortController | null };
  update: (change: (state: KickState) => KickState) => void;
  observed: (member: ModerationMember) => void;
  accessChanged: () => void;
};

/** Retain one confirmed incarnation through an unknown HTTP result. An explicit
 * retry addresses that same membership even if the user has rejoined meanwhile.
 * Logical scope retirement discards local intent; abort cannot undo server work.
 */
export function useKickMember(
  scope: ModerationScope,
  ref: ScopeRef,
  observed: Operation['observed'],
  accessChanged: () => void,
) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const pending = useRef<AbortController | null>(null);
  const update = useCallback<Operation['update']>(
    (change) => {
      if (currentModerationScope(scope, ref))
        setStored((previous) =>
          change(previous.scope === scope ? previous : empty(scope)),
        );
    },
    [ref, scope],
  );
  useEffect(() => {
    pending.current = null;
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [scope]);
  const operation = {
    scope,
    ref,
    state: stateRef,
    pending,
    update,
    observed,
    accessChanged,
  };
  return {
    ...state,
    supported: Boolean(scope.adapter.kick),
    ...useKickActions(operation),
  };
}

function useKickActions(operation: Operation) {
  const { scope, ref, state, pending, update } = operation;
  const select = useCallback(
    (member: ModerationMember) => {
      if (
        !currentModerationScope(scope, ref) ||
        !scope.adapter.kick ||
        pending.current ||
        state.current.uncertain ||
        !member.displayName ||
        member.userId === getActiveSession()?.identity.userId
      )
        return;
      // A caller's later roster mutation must not change the captured identity.
      const selected = { ...member };
      state.current = { ...empty(scope), selected };
      update(() => state.current);
      return true;
    },
    [scope, ref, pending, state, update],
  );
  const cancel = useCallback(() => {
    if (pending.current || state.current.uncertain) return;
    state.current = empty(scope);
    update(() => state.current);
  }, [scope, pending, state, update]);
  const submit = useCallback(() => executeKick(operation), [operation]);
  return { select, cancel, submit };
}

/** Record commit before refreshing observations. Only the exact selected identity
 * can be removed locally; a later observed rejoin must remain visible. Definite
 * denials release intent, while an unknown result retains it for manual retry.
 */
async function executeKick(operation: Operation) {
  const { scope, ref, state, pending, update } = operation;
  const selected = state.current.selected;
  if (
    !currentModerationScope(scope, ref) ||
    !selected ||
    !scope.adapter.kick ||
    pending.current
  )
    return;
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) && !controller.signal.aborted;
  update((value) => ({ ...value, busy: true, error: '', notice: '' }));
  let confirmed = false;
  try {
    await scope.adapter.kick(
      scope.serverId,
      selected.membershipId,
      controller.signal,
    );
    if (!current()) return;
    confirmed = true;
    update(() => ({
      ...empty(scope),
      notice:
        'El miembro fue expulsado. Puede volver con otra invitación válida.',
    }));
  } catch (failure) {
    if (current()) recordKickFailure(operation, failure);
  } finally {
    if (pending.current === controller) pending.current = null;
  }
  if (confirmed && current()) operation.observed(selected);
}

function recordKickFailure(operation: Operation, failure: unknown) {
  const error = moderationError(failure);
  // An injected transport's unclassified rejection also cannot disprove commit.
  const uncertain =
    error.code === 'uncertain' ||
    error.code === 'service_unavailable' ||
    error.code === 'cancelled';
  operation.update((value) => ({
    ...value,
    busy: false,
    uncertain,
    error: error.message,
  }));
  if (
    !uncertain &&
    ['forbidden', 'unavailable', 'session_expired'].includes(error.code)
  )
    operation.accessChanged();
}
