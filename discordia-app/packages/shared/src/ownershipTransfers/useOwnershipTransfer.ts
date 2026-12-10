import { useLiveRefresh } from '../live/LiveGatewayProvider';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  OwnershipTransferError,
  type OwnershipTransfer,
  type OwnershipTransferDecision,
  type OwnershipTransfersAdapter,
} from './ownershipTransfers';

type UncertainOperation =
  | Readonly<{ operation: 'propose'; targetMembershipId: string }>
  | Readonly<{
      operation: 'resolve';
      transferId: string;
      decision: OwnershipTransferDecision;
    }>;

const sessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\u0000${identity.sessionId}` : null;
};
const serverSnapshot = () => null;

/** Keep one participant-visible transfer observation per server and logical
 * login. Reads are retired on scope changes so a late response cannot appear
 * in another server or account. An uncertain command is deliberately retained
 * until explicit retry or reconciliation; token renewal keeps the same login.
 * Acknowledgements are separate from GET observations, so opening a panel does
 * not announce a new mutation. A failed follow-up refresh retains an accepted
 * command's acknowledgement without manufacturing success for an uncertain one.
 */
export function useOwnershipTransfer(
  serverId: string,
  adapter: OwnershipTransfersAdapter,
  refreshServer: () => Promise<void>,
) {
  const currentSession = useSyncExternalStore(
    subscribeToSession,
    sessionKey,
    serverSnapshot,
  );
  const [transfer, setTransfer] = useState<OwnershipTransfer | null>(null);
  const [loading, setLoading] = useState(true);
  const [acknowledged, setAcknowledged] = useState<OwnershipTransfer | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<OwnershipTransferError | null>(null);
  const [uncertain, setUncertain] = useState<UncertainOperation | null>(null);
  const scope = useRef({
    serverId,
    adapter,
    session: currentSession,
    version: 0,
  });
  if (
    scope.current.serverId !== serverId ||
    scope.current.adapter !== adapter ||
    scope.current.session !== currentSession
  ) {
    scope.current = {
      serverId,
      adapter,
      session: currentSession,
      version: scope.current.version + 1,
    };
    // A membership transfer belongs to this server and logical login only.
    // Retiring it synchronously prevents a previous account's pending command
    // from being rendered during the next effect's network read.
    setTransfer(null);
    setAcknowledged(null);
    setUncertain(null);
    setError(null);
    setLoading(true);
  }
  const version = scope.current.version;
  const active = useRef<AbortController | null>(null);
  const mutationActive = useRef(false);

  const refresh = useCallback(async () => {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    const ownedVersion = scope.current.version;
    setLoading(true);
    setError(null);
    try {
      const value = await adapter.pending(serverId, controller.signal);
      if (
        !controller.signal.aborted &&
        scope.current.version === ownedVersion
      ) {
        setTransfer(value);
      }
    } catch (reason) {
      if (
        !controller.signal.aborted &&
        scope.current.version === ownedVersion
      ) {
        setTransfer(null);
        setError(
          reason instanceof OwnershipTransferError
            ? reason
            : new OwnershipTransferError('service_unavailable'),
        );
      }
    } finally {
      if (
        !controller.signal.aborted &&
        scope.current.version === ownedVersion
      ) {
        setLoading(false);
      }
    }
  }, [adapter, serverId, version]);
  // Addressed to the two participants only; the payload names the server.
  useLiveRefresh(['server.ownership_transfer.changed'], () => void refresh());

  useEffect(() => {
    void refresh();
    return () => active.current?.abort();
  }, [refresh]);

  const run = useCallback(
    async (operation: UncertainOperation) => {
      if (mutationActive.current || !currentSession) return;
      const controller = new AbortController();
      const ownedVersion = scope.current.version;
      mutationActive.current = true;
      setBusy(true);
      setError(null);
      try {
        const next =
          operation.operation === 'propose'
            ? await adapter.propose(
                serverId,
                operation.targetMembershipId,
                controller.signal,
              )
            : await adapter.resolve(
                serverId,
                operation.transferId,
                operation.decision,
                controller.signal,
              );
        if (scope.current.version !== ownedVersion) return;
        setTransfer(next);
        setAcknowledged(next);
        setUncertain(null);
        if (
          operation.operation === 'resolve' &&
          operation.decision === 'accepted'
        ) {
          await refreshServer();
        }
      } catch (reason) {
        if (scope.current.version !== ownedVersion) return;
        const nextError =
          reason instanceof OwnershipTransferError
            ? reason
            : new OwnershipTransferError('uncertain');
        setError(nextError);
        if (nextError.code === 'uncertain') setUncertain(operation);
      } finally {
        mutationActive.current = false;
        if (scope.current.version === ownedVersion) setBusy(false);
      }
    },
    [adapter, currentSession, refreshServer, serverId],
  );

  const propose = useCallback(
    (targetMembershipId: string) =>
      run({ operation: 'propose', targetMembershipId }),
    [run],
  );
  const decide = useCallback(
    (decision: OwnershipTransferDecision) => {
      if (!transfer || transfer.status !== 'pending') return Promise.resolve();
      return run({ operation: 'resolve', transferId: transfer.id, decision });
    },
    [run, transfer],
  );
  const retryUncertain = useCallback(async () => {
    if (uncertain) await run(uncertain);
  }, [run, uncertain]);

  return {
    transfer,
    acknowledged,
    loading,
    busy,
    error,
    uncertain,
    refresh,
    propose,
    decide,
    retryUncertain,
  };
}
