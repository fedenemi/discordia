import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { serverErrorMessage } from './servers';
import {
  MembershipOwnerError,
  OWNER_DEPARTURE_MESSAGE,
  type MembershipAdapter,
  type ServerMembership,
} from './membership';

function sessionKey() {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\0${identity.sessionId}` : null;
}

type DepartureState = {
  visible: boolean;
  busy: boolean;
  membership: ServerMembership | null;
  error: string;
  uncertain: boolean;
};
const initial: DepartureState = {
  visible: false,
  busy: false,
  membership: null,
  error: '',
  uncertain: false,
};

/** Token renewal preserves an intent; another login, server, adapter or unmount
 * retires it. Guard callbacks as well as aborting because abort cannot undo a
 * committed DELETE and an adapter might finish after cancellation.
 */
function useDepartureScope(serverId: string, adapter: MembershipAdapter) {
  const key = useSyncExternalStore(subscribeToSession, sessionKey, () => null);
  const scope = useMemo(
    () => ({
      serverId,
      adapter,
      key,
      active: true,
      busy: false,
      controller: null as AbortController | null,
    }),
    [serverId, adapter, key],
  );
  const current = useRef(scope);
  current.current = scope;
  useEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
      scope.controller?.abort();
    };
  }, [scope]);
  const valid = () =>
    scope.active &&
    current.current === scope &&
    scope.key !== null &&
    scope.key === sessionKey();
  return { scope, valid };
}

type DepartureContext = ReturnType<typeof useDepartureScope> & {
  update: (state: DepartureState) => void;
  complete: () => void;
};

/** Inspect authoritative membership instead of inferring departure from 204.
 * Another device may already have rejoined: retain that incarnation and require
 * fresh confirmation. An unavailable read never erases visible navigation.
 */
async function inspectMembership(
  ctx: DepartureContext,
  previous: ServerMembership | null,
  afterWrite: boolean,
) {
  const { scope } = ctx;
  const membership = await scope.adapter.current(
    scope.serverId,
    scope.controller!.signal,
  );
  if (!ctx.valid()) return;
  if (!membership) {
    ctx.complete();
    return;
  }
  const replaced =
    previous && previous.membershipId !== membership.membershipId;
  ctx.update({
    visible: true,
    busy: false,
    membership,
    uncertain: afterWrite && !replaced,
    error: membership.isOwner
      ? OWNER_DEPARTURE_MESSAGE
      : replaced
        ? 'Tu membresía cambió. Confirmá de nuevo si querés salir.'
        : afterWrite
          ? 'Todavía no pudimos confirmar la salida. Comprobá tu membresía.'
          : '',
  });
}

/** Serialize same-turn commands. Network uncertainty permits only a read; no
 * automatic mutation replay or retargeting can remove an unconfirmed rejoin.
 */
async function runDeparture(
  ctx: DepartureContext,
  state: DepartureState,
  confirm: boolean,
) {
  const { scope } = ctx;
  if (!ctx.valid() || scope.busy) return;
  const target = state.membership;
  if (confirm && (!target || target.isOwner || state.uncertain)) return;
  scope.busy = true;
  scope.controller = new AbortController();
  ctx.update({ ...state, visible: true, busy: true, error: '' });
  try {
    if (confirm)
      await scope.adapter.leave(
        scope.serverId,
        target!.membershipId,
        scope.controller.signal,
      );
    if (!ctx.valid()) return;
    await inspectMembership(ctx, target, confirm);
  } catch (error) {
    const owner = error instanceof MembershipOwnerError;
    ctx.update({
      ...state,
      visible: true,
      busy: false,
      membership: owner && target ? { ...target, isOwner: true } : target,
      uncertain: owner ? false : confirm || state.uncertain,
      error: serverErrorMessage(error),
    });
  } finally {
    scope.busy = false;
    scope.controller = null;
  }
}

/** Shared confirmation and recovery state; platforms own rendering/navigation.
 * Only a current, non-owner membership can be confirmed. Capture its exact ID
 * and recheck after the write before withdrawing server-owned client resources.
 */
export function useServerDeparture(
  serverId: string,
  adapter: MembershipAdapter,
  departed: () => void,
) {
  const lifecycle = useDepartureScope(serverId, adapter);
  const { scope, valid } = lifecycle;
  const complete = useRef(departed);
  complete.current = departed;
  const [stored, setStored] = useState({ scope, state: initial });
  const state = stored.scope === scope ? stored.state : initial;
  const update = (next: DepartureState) => {
    if (valid()) setStored({ scope, state: next });
  };
  const ctx: DepartureContext = {
    ...lifecycle,
    update,
    complete: () => complete.current(),
  };
  return {
    ...state,
    open: () => runDeparture(ctx, state, false),
    check: () => runDeparture(ctx, state, false),
    confirm: () => runDeparture(ctx, state, true),
    cancel: () => {
      if (!scope.busy) update(initial);
    },
  };
}
