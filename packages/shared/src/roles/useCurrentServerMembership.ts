import { useEffect, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type {
  MembershipAdapter,
  ServerMembership,
} from '../servers/membership';

const sessionKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : '';
};

/** Resolve only the caller's current membership. A logical-login or server
 * change hides the previous identity immediately and retires its request. */
export function useCurrentServerMembership(
  serverId: string,
  adapter: MembershipAdapter | undefined,
) {
  const login = useSyncExternalStore(subscribeToSession, sessionKey, () => '');
  const key = `${login}:${serverId}`;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    adapter?: MembershipAdapter;
    member?: ServerMembership;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    if (login && adapter) {
      void adapter
        .current(serverId, controller.signal)
        .then((member) => {
          if (!controller.signal.aborted && sessionKey() === login) {
            setState({ key, adapter, member: member ?? undefined });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && sessionKey() === login) {
            setState({
              key,
              adapter,
              error: 'No pudimos consultar tu membresía.',
            });
          }
        });
    }
    return () => controller.abort();
  }, [adapter, key, login, revision, serverId]);
  const current = state?.key === key && state.adapter === adapter;
  return {
    member: current ? state.member : undefined,
    error: current ? state.error : undefined,
    loading: Boolean(login && adapter && !current),
    available: Boolean(adapter),
    retry: () => {
      setState(undefined);
      setRevision((value) => value + 1);
    },
  };
}
