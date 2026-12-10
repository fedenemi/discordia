import { useCallback, useEffect, useRef, useState } from 'react';
import { createServerRequestId } from '../servers/servers';
import {
  ModerationError,
  moderationError,
  type CurrentMemberMute,
  type MemberMute,
  type ModerationMember,
  type MuteCommand,
} from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type MuteAction = 'apply' | 'revoke';
type MuteState = Readonly<{
  scope: ModerationScope;
  selected: ModerationMember | null;
  action: MuteAction | null;
  duration: string;
  busy: boolean;
  uncertain: boolean;
  error: string;
  notice: string;
}>;
const empty = (scope: ModerationScope): MuteState => ({
  scope,
  selected: null,
  action: null,
  duration: '15',
  busy: false,
  uncertain: false,
  error: '',
  notice: '',
});
type Update = (change: (value: MuteState) => MuteState) => void;
type Operation = {
  scope: ModerationScope;
  ref: ScopeRef;
  state: { current: MuteState };
  attempt: { current: MuteCommand | null };
  pending: { current: AbortController | null };
  update: Update;
  observed: (membershipId: string, mute: CurrentMemberMute | null) => void;
  accessLost: () => void;
  accessChanged: () => void;
};

/** Own one mute intent across panel close/reopen. An uncertain apply retains its
 * absolute expiry and request ID; only an exact acknowledgement or current-state
 * reconciliation releases it. Revocation retains the concrete mute ID so a retry
 * can never revoke a later mute.
 */
export function useMemberMute(
  scope: ModerationScope,
  ref: ScopeRef,
  observed: Operation['observed'],
  accessLost: () => void,
  accessChanged: () => void,
) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const attempt = useRef<MuteCommand | null>(null);
  const pending = useRef<AbortController | null>(null);
  const update = useCallback<Update>(
    (change) => {
      if (currentModerationScope(scope, ref))
        setStored((previous) =>
          change(previous.scope === scope ? previous : empty(scope)),
        );
    },
    [ref, scope],
  );
  useEffect(() => {
    attempt.current = null;
    pending.current = null;
    return () => {
      pending.current?.abort();
      pending.current = null;
      attempt.current = null;
    };
  }, [scope]);
  const operation = {
    scope,
    ref,
    state: stateRef,
    attempt,
    pending,
    update,
    observed,
    accessLost,
    accessChanged,
  };
  const select = (member: ModerationMember) => {
    if (pending.current || stateRef.current.uncertain || !member.displayName)
      return;
    attempt.current = null;
    update(() => ({
      ...empty(scope),
      selected: member,
      action: member.currentMute ? 'revoke' : 'apply',
    }));
    return true;
  };
  const cancel = () => {
    if (pending.current || stateRef.current.uncertain) return;
    attempt.current = null;
    update(() => empty(scope));
  };
  const setDuration = (duration: string) => {
    if (!pending.current && !stateRef.current.uncertain)
      update((value) => ({ ...value, duration, error: '' }));
  };
  return {
    ...state,
    select,
    cancel,
    setDuration,
    submit: () => executeMute(operation, false),
    reconcile: () => executeMute(operation, true),
  };
}

function prepareCommand(state: MuteState, attempt: Operation['attempt']) {
  if (attempt.current) return attempt.current;
  if (!state.selected || state.action !== 'apply')
    throw new ModerationError('invalid_input');
  const minutes = Number(state.duration);
  if (!Number.isFinite(minutes) || minutes <= 0)
    throw new Error('Ingresá una duración mayor que cero.');
  return {
    membershipId: state.selected.membershipId,
    requestId: createServerRequestId(),
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
    reason: null,
  } satisfies MuteCommand;
}

async function executeMute(operation: Operation, readOnly: boolean) {
  const { scope, ref, state, pending, update } = operation;
  const selected = state.current.selected;
  const action = state.current.action;
  if (
    !selected ||
    !action ||
    pending.current ||
    !currentModerationScope(scope, ref) ||
    (readOnly && action !== 'apply')
  )
    return;
  let command: MuteCommand | null = null;
  if (action === 'apply') {
    try {
      command = prepareCommand(state.current, operation.attempt);
      operation.attempt.current = command;
    } catch (failure) {
      update((value) => ({
        ...value,
        error:
          failure instanceof Error ? failure.message : 'Revisá la duración.',
      }));
      return;
    }
  }
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) && !controller.signal.aborted;
  update((value) => ({ ...value, busy: true, error: '', notice: '' }));
  try {
    if (action === 'apply') {
      const result = readOnly
        ? await scope.adapter.currentMute(
            scope.serverId,
            command!.membershipId,
            controller.signal,
          )
        : await scope.adapter.applyMute(
            scope.serverId,
            command!,
            controller.signal,
          );
      assertCommand(result, command!);
      if (!current()) return;
      operation.attempt.current = null;
      update(() => ({
        ...empty(scope),
        notice: 'Mute aplicado correctamente.',
      }));
      operation.observed(selected.membershipId, {
        id: result.id,
        expiresAt: result.expiresAt,
      });
    } else {
      const mute = selected.currentMute;
      if (!mute) throw new ModerationError('conflict');
      await scope.adapter.revokeMute(
        scope.serverId,
        selected.membershipId,
        mute.id,
        controller.signal,
      );
      if (!current()) return;
      update(() => ({
        ...empty(scope),
        notice: 'Mute levantado correctamente.',
      }));
      operation.observed(selected.membershipId, null);
    }
  } catch (failure) {
    if (current()) recordFailure(operation, failure, readOnly);
  } finally {
    if (pending.current === controller) pending.current = null;
  }
}

function assertCommand(result: MemberMute, command: MuteCommand) {
  if (
    result.membershipId !== command.membershipId ||
    result.requestId !== command.requestId ||
    result.reason !== command.reason ||
    Date.parse(result.expiresAt) !== Date.parse(command.expiresAt) ||
    result.revokedAt !== null
  )
    throw new ModerationError('uncertain');
}

function recordFailure(
  operation: Operation,
  failure: unknown,
  readOnly: boolean,
) {
  const error = moderationError(failure);
  const uncertain = readOnly || error.code === 'uncertain';
  if (!uncertain) operation.attempt.current = null;
  operation.update((value) => ({
    ...value,
    busy: false,
    uncertain,
    error: error.message,
  }));
  if (['forbidden', 'unavailable', 'session_expired'].includes(error.code))
    operation.accessLost();
  else if (error.code === 'conflict') operation.accessChanged();
}
