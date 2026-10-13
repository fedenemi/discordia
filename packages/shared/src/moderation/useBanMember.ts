import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveSession } from '../auth/activeSession';
import { createServerRequestId } from '../servers/servers';
import {
  ModerationError,
  moderationError,
  validateBanReason,
  normalizeBanReason,
  type BanCommand,
  type ModerationMember,
  type ServerBan,
} from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type BanState = Readonly<{
  scope: ModerationScope;
  selected: ModerationMember | null;
  reason: string;
  busy: boolean;
  uncertain: boolean;
  error: string;
  notice: string;
}>;
function empty(scope: ModerationScope): BanState {
  return {
    scope,
    selected: null,
    reason: '',
    busy: false,
    uncertain: false,
    error: '',
    notice: '',
  };
}
type Attempt = { current: BanCommand | null };
type Pending = { current: AbortController | null };
type Update = (change: (value: BanState) => BanState) => void;
type StateRef = { current: BanState };
type Observed = (userId: string, active: boolean) => void;

/** Keep a single confirmed intent in memory across panel close/reopen. Uncertainty
 * freezes its user, reason and key: cancellation cannot undo server work, and a
 * read finding no current ban does not prove that an in-flight write failed.
 * Only logical scope retirement discards that intent without resolving it.
 */
export function useBanMember(
  scope: ModerationScope,
  ref: ScopeRef,
  observed: Observed,
  accessChanged: () => void,
) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const attempt = useRef<BanCommand | null>(null);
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
  const actions = useBanActions({
    scope,
    ref,
    state: stateRef,
    attempt,
    pending,
    update,
    observed,
    accessChanged,
  });
  const selection = useBanSelection(scope, stateRef, attempt, pending, update);
  return { ...state, ...actions, ...selection };
}

function useBanSelection(
  scope: ModerationScope,
  stateRef: StateRef,
  attempt: Attempt,
  pending: Pending,
  update: Update,
) {
  const select = useCallback(
    (member: ModerationMember) => {
      if (
        pending.current ||
        stateRef.current.uncertain ||
        !member.displayName ||
        member.userId === getActiveSession()?.identity.userId
      )
        return;
      attempt.current = null;
      update(() => ({ ...empty(scope), selected: member }));
      return true;
    },
    [scope, update],
  );
  const cancel = useCallback(() => {
    if (pending.current || stateRef.current.uncertain) return;
    attempt.current = null;
    update(() => empty(scope));
  }, [scope, update]);
  const setReason = useCallback(
    (reason: string) => {
      if (!pending.current && !stateRef.current.uncertain)
        update((value) => ({ ...value, reason, error: '' }));
    },
    [update],
  );
  return { select, cancel, setReason };
}

function prepareCommand(state: BanState, attempt: Attempt): BanCommand {
  if (attempt.current) return attempt.current;
  if (!state.selected?.displayName) throw new ModerationError('invalid_input');
  const validation = validateBanReason(state.reason);
  if (validation) throw new Error(validation);
  return {
    userId: state.selected.userId,
    requestId: createServerRequestId(),
    reason: normalizeBanReason(state.reason),
  };
}
function banNotice(ban: ServerBan): string {
  return ban.revokedAt === null
    ? 'El miembro está baneado y ya no pertenece al servidor.'
    : 'La acción anterior se confirmó, pero ese baneo ya fue revocado. Actualizá los miembros.';
}

type BanOperation = {
  scope: ModerationScope;
  ref: ScopeRef;
  state: StateRef;
  attempt: Attempt;
  pending: Pending;
  update: Update;
  observed: Observed;
  accessChanged: () => void;
};

function useBanActions(operation: BanOperation) {
  const run = useCallback(
    (readOnly: boolean) => executeBan(operation, readOnly),
    [operation],
  );
  return {
    submit: useCallback(() => run(false), [run]),
    reconcile: useCallback(() => run(true), [run]),
  };
}

function beginCommand(operation: BanOperation) {
  try {
    return prepareCommand(operation.state.current, operation.attempt);
  } catch (error) {
    operation.update((value) => ({
      ...value,
      error: error instanceof Error ? error.message : 'Revisá el motivo.',
    }));
    return null;
  }
}

/** Dispatch only one explicit operation and ignore results after scope retirement.
 * The command key is retained on uncertain results; refresh cannot undo an observed
 * mutation, so callbacks run only after its outcome has already been recorded.
 */
async function executeBan(operation: BanOperation, readOnly: boolean) {
  const { scope, ref, attempt, pending, update } = operation;
  if (!currentModerationScope(scope, ref) || pending.current) return;
  const command = beginCommand(operation);
  if (!command) return;
  attempt.current = command;
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) && !controller.signal.aborted;
  update((value) => ({ ...value, busy: true, error: '', notice: '' }));
  let result: ServerBan | undefined;
  try {
    result = readOnly
      ? await scope.adapter.current(
          scope.serverId,
          command.userId,
          controller.signal,
        )
      : await scope.adapter.ban(scope.serverId, command, controller.signal);
    if (!current()) return;
    attempt.current = null;
    update((value) => ({
      ...value,
      selected: null,
      busy: false,
      uncertain: false,
      notice: banNotice(result!),
    }));
  } catch (failure) {
    if (current()) recordFailure(operation, failure, readOnly);
  } finally {
    if (pending.current === controller) pending.current = null;
  }
  if (result && current())
    operation.observed(command.userId, result.revokedAt === null);
}

/** A failed reconciliation cannot unfreeze a write: absence can race its commit.
 * Definite command denials release intent and refresh the current access view.
 */
function recordFailure(
  operation: BanOperation,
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
  if (
    ['forbidden', 'unavailable', 'conflict', 'session_expired'].includes(
      error.code,
    )
  )
    operation.accessChanged();
}
