/** Terminal presentation exclusions live for one logical login, independently
 * of routes. They are not persistent recovery references or deletion audit.
 */
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { useSyncExternalStore } from 'react';

/** Read the existing login fence without granting platforms another retirement
 * writer. Route guards and media owners must observe the same exclusions as
 * discovery, navigation and notification registration; references are unrelated.
 */
export function useRetiredServerIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeToServerRetirement,
    terminalServerIds,
    terminalServerIds,
  );
}

export function serverSessionKey(): string | null {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\0${identity.sessionId}` : null;
}

let identity = serverSessionKey();
let excluded: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
subscribeToSession(() => {
  const next = serverSessionKey();
  if (identity === next) return;
  identity = next;
  excluded = new Set();
  listeners.forEach((notify) => notify());
});

export function subscribeToServerRetirement(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function terminalServerIds(): ReadonlySet<string> {
  return excluded;
}
export function isServerRetired(serverId: string): boolean {
  return excluded.has(serverId);
}

/** Capture identity at the observation owner, not at a late callback. Only
 * acknowledged operations and explicit deletion signals may establish this fence.
 */
export function retireServer(
  serverId: string,
  ownerIdentity: string | null,
): void {
  if (!ownerIdentity || ownerIdentity !== identity || excluded.has(serverId))
    return;
  excluded = new Set([...excluded, serverId]);
  listeners.forEach((notify) => notify());
}
