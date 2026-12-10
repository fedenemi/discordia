import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  defaultInvitationExpiry,
  invitationError,
  validateInvitationInput,
  type CreatedInvitation,
  type InvitationError,
  type InvitationPage,
  type InvitationsAdapter,
} from './invitations';

/** Each mounted operation owns its cancellation. Replacing a read or leaving the
 * screen prevents stale state updates; aborting a mutation cannot undo its commit.
 * The Web owner also keys this feature by server and login session, so secrets do
 * not survive a same-user re-login. Access-token rotation keeps that key unchanged.
 */
function useInvitationRequest() {
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  return useCallback(() => {
    controller.current?.abort();
    controller.current = new AbortController();
    return controller.current;
  }, []);
}

type ListState = InvitationPage & {
  loading: boolean;
  loaded: boolean;
  error?: InvitationError;
};
const emptyList: ListState = {
  invitations: [],
  nextCursor: null,
  loading: true,
  loaded: false,
};

function mergePage(
  previous: ListState,
  page: InvitationPage,
  cursor: string | null,
): ListState {
  const invitations = cursor
    ? [
        ...new Map(
          [...previous.invitations, ...page.invitations].map((row) => [
            row.id,
            row,
          ]),
        ).values(),
      ]
    : page.invitations;
  return { ...page, invitations, loaded: true, loading: false };
}

function useInvitationDraft() {
  const [expiry, setExpiry] = useState<string>(defaultInvitationExpiry);
  const [maxUses, setMaxUses] = useState('');
  const [validation, setValidation] = useState(() =>
    validateInvitationInput(defaultInvitationExpiry, ''),
  );
  function check() {
    const checked = validateInvitationInput(expiry, maxUses);
    setValidation(checked);
    return checked.input;
  }
  return { expiry, setExpiry, maxUses, setMaxUses, ...validation, check };
}

/** Load one bounded page per explicit action. A refresh replaces the snapshot;
 * loading another page retains prior rows. A cursor may become unauthorized while
 * first-page access remains valid, so retry that page before declaring lost access.
 * Never retain rows after a cursor authority error: roles may have changed.
 */
export function useInvitationList(
  serverId: string,
  adapter: InvitationsAdapter,
) {
  const [state, setState] = useState<ListState>(emptyList);
  const start = useInvitationRequest();
  const load = useCallback(
    async (cursor: string | null = null) => {
      const operation = start();
      setState((previous) => ({
        ...previous,
        loading: true,
        error: undefined,
      }));
      try {
        const page = await adapter.list(serverId, cursor, operation.signal);
        if (!operation.signal.aborted)
          setState((previous) => mergePage(previous, page, cursor));
      } catch (failure) {
        if (operation.signal.aborted) return;
        const error = invitationError(failure);
        if (cursor && error.code === 'unavailable') {
          setState(emptyList);
          try {
            const page = await adapter.list(serverId, null, operation.signal);
            if (!operation.signal.aborted)
              setState((previous) => mergePage(previous, page, null));
          } catch (recoveryFailure) {
            if (!operation.signal.aborted)
              setState({
                ...emptyList,
                error: invitationError(recoveryFailure),
                loading: false,
              });
          }
          return;
        }
        setState((previous) => ({
          ...(['unavailable', 'session_expired'].includes(error.code)
            ? emptyList
            : previous),
          error,
          loading: false,
        }));
      }
    },
    [adapter, serverId, start],
  );
  useEffect(() => void load(), [load]);
  const refresh = useCallback(() => void load(), [load]);
  useLiveRefresh(['server.invitations.changed'], refresh, serverId);
  function remove(id: string) {
    setState((previous) => ({
      ...previous,
      invitations: previous.invitations.filter((row) => row.id !== id),
    }));
  }
  return {
    ...state,
    refresh,
    loadMore: () => {
      if (!state.loading && state.nextCursor) void load(state.nextCursor);
    },
    remove,
  };
}

/** Hold the one-time link only in this mounted feature. Explicit acknowledgement
 * is required before retrying an uncertain create; there is no idempotency key in
 * the provider contract and a lost response may already have created another row.
 */
export function useCreateInvitation(
  serverId: string,
  adapter: InvitationsAdapter,
  onCreated: () => void,
) {
  const draft = useInvitationDraft();
  const [created, setCreated] = useState<CreatedInvitation>();
  const [error, setError] = useState<InvitationError>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const start = useInvitationRequest();
  async function submit() {
    if (
      submitting.current ||
      created ||
      (error?.code === 'creation_uncertain' && !acknowledged)
    )
      return;
    const input = draft.check();
    if (!input) return;
    const operation = start();
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    setAcknowledged(false);
    try {
      const result = await adapter.create(serverId, input, operation.signal);
      if (!operation.signal.aborted) {
        setCreated(result);
        onCreated();
      }
    } catch (failure) {
      if (!operation.signal.aborted) setError(invitationError(failure));
    } finally {
      submitting.current = false;
      if (!operation.signal.aborted) setBusy(false);
    }
  }
  return {
    ...draft,
    created,
    forgetLink: () => setCreated(undefined),
    error,
    acknowledged,
    setAcknowledged,
    busy,
    submit,
  };
}

/** Only a confirmed 204 removes a row. On network failure retain the row so a
 * user can retry the same idempotent revocation or refresh current server state.
 */
export function useRevokeInvitation(
  serverId: string,
  adapter: InvitationsAdapter,
  onRevoked: (id: string) => void,
) {
  const [pendingId, setPendingId] = useState<string>();
  const [error, setError] = useState<InvitationError>();
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const submitting = useRef(false);
  const start = useInvitationRequest();
  function select(id?: string) {
    if (submitting.current) return;
    setPendingId(id);
    setError(undefined);
    setConfirmation('');
  }
  async function confirm() {
    if (!pendingId || submitting.current) return;
    const operation = start();
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await adapter.revoke(serverId, pendingId, operation.signal);
      if (!operation.signal.aborted) {
        onRevoked(pendingId);
        setPendingId(undefined);
        setConfirmation(
          'Invitación revocada. El enlace ya no permite nuevos ingresos.',
        );
      }
    } catch (failure) {
      if (!operation.signal.aborted) setError(invitationError(failure));
    } finally {
      submitting.current = false;
      if (!operation.signal.aborted) setBusy(false);
    }
  }
  return { pendingId, error, busy, confirmation, select, confirm };
}
