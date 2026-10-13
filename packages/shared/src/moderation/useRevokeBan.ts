import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ModerationError,
  type NamedServerBan,
  type ServerBan,
} from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type Revocation = {
  scope: ModerationScope;
  selected: NamedServerBan | null;
  busy: boolean;
  uncertain: boolean;
  error: string;
  notice: string;
};
const empty = (scope: ModerationScope): Revocation => ({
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
  state: { current: Revocation };
  pending: { current: AbortController | null };
  update: (change: (value: Revocation) => Revocation) => void;
  observed: (id: string) => void;
  accessLost: () => void;
};

/** Freeze the selected retained ban across uncertain results and panel closes.
 * A UUID remains usable when Users cannot supply a name. Only an exact validated
 * DELETE acknowledgement proves this record was revoked; catalog absence cannot.
 * Replaying this ID cannot revoke a later ban for the same account.
 */
export function useRevokeBan(
  scope: ModerationScope,
  ref: ScopeRef,
  observed: (id: string) => void,
  accessLost: () => void,
) {
  const { state, stateRef, update } = useRevocationState(scope, ref);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [scope],
  );
  const select = (ban: NamedServerBan) => {
    if (
      !pending.current &&
      !stateRef.current.uncertain &&
      ban.revokedAt === null
    ) {
      update(() => ({ ...empty(scope), selected: ban }));
      return true;
    }
  };
  const cancel = () => {
    if (!pending.current && !stateRef.current.uncertain)
      update(() => empty(scope));
  };
  return {
    ...state,
    select,
    cancel,
    submit: () =>
      executeRevocation({
        scope,
        ref,
        state: stateRef,
        pending,
        update,
        observed,
        accessLost,
      }),
  };
}

function useRevocationState(scope: ModerationScope, ref: ScopeRef) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const update = useCallback(
    (change: (value: Revocation) => Revocation) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : empty(scope)),
        );
    },
    [scope, ref],
  );
  return { state, stateRef, update };
}

/** Match creation audit as well as identity so malformed successful responses do
 * not silently resolve intent. Revocation audit may belong to another moderator
 * because Servers returns the same retained row for an authorized repeat.
 */
function assertRevoked(result: ServerBan, selected: NamedServerBan) {
  if (
    result.id !== selected.id ||
    result.serverId !== selected.serverId ||
    result.userId !== selected.userId ||
    result.actorId !== selected.actorId ||
    result.requestId !== selected.requestId ||
    result.reason !== selected.reason ||
    result.createdAt !== selected.createdAt ||
    !result.revokedAt ||
    !result.revokedBy
  )
    throw new ModerationError('uncertain');
}

async function executeRevocation(operation: Operation) {
  const { scope, ref, pending, update } = operation;
  const selected = operation.state.current.selected;
  if (!selected || pending.current || !currentModerationScope(scope, ref))
    return;
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) && !controller.signal.aborted;
  update((value) => ({ ...value, busy: true, error: '', notice: '' }));
  let confirmed = false;
  try {
    const result = await scope.adapter.revokeBan(
      scope.serverId,
      selected.id,
      controller.signal,
    );
    if (!current()) return;
    assertRevoked(result, selected);
    confirmed = true;
    update(() => ({
      ...empty(scope),
      notice:
        'Baneo revocado. El usuario podrá volver con una invitación válida.',
    }));
  } catch (failure) {
    if (current()) revocationFailure(operation, failure);
  } finally {
    if (pending.current === controller) pending.current = null;
  }
  if (confirmed && current()) operation.observed(selected.id);
}

function revocationFailure(operation: Operation, failure: unknown) {
  const error =
    failure instanceof ModerationError
      ? failure
      : new ModerationError('uncertain');
  const denied = ['forbidden', 'unavailable', 'session_expired'].includes(
    error.code,
  );
  operation.update((value) => ({
    ...value,
    busy: false,
    uncertain: value.uncertain || error.code === 'uncertain',
    error: denied
      ? 'El baneo o tu permiso de moderación ya no está disponible. Actualizá el servidor.'
      : error.code === 'uncertain'
        ? 'No pudimos confirmar la revocación. Podés reintentar la misma acción.'
        : error.message,
  }));
  if (denied) operation.accessLost();
}
