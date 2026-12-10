import { useEffect, useRef, useSyncExternalStore } from 'react';

import { liveGateway, type LiveGateway } from './liveGateway';

/** Event names the Backoffice reacts to; owners are noted for whoever changes them. */
export const liveEvents = {
  /** Users: an account was suspended or reactivated. */
  accountsChanged: 'staff.accounts.changed',
  /** Servers: a server was suspended or reactivated. */
  serversChanged: 'staff.servers.changed',
  /** Users: an incident was published or resolved. */
  platformStatusChanged: 'platform.status.changed',
} as const;

/**
 * Read a screen's data again when one of its live events arrives, or when the
 * session socket reports ready after a (re)connection. The events carry no
 * data, so the read goes through the normal staff-authorized request. Nothing
 * here runs on a timer or on focus: an unchanged screen costs no requests.
 */
export function useLiveRefresh(
  events: readonly string[],
  refresh: () => void,
  gateway: LiveGateway = liveGateway,
): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  const names = events.join(' ');
  useEffect(() => {
    const run = () => latest.current();
    const stops = names.split(' ').map(name => gateway.onEvent(name, run));
    stops.push(gateway.onResync(run));
    return () => stops.forEach(stop => stop());
  }, [gateway, names]);
}

/** True while the socket is trying to come back, for a "Reconnecting…" notice. */
export function useLiveReconnecting(gateway: LiveGateway = liveGateway): boolean {
  return (
    useSyncExternalStore(gateway.onStatus, gateway.status, gateway.status) ===
    'reconnecting'
  );
}
