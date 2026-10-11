import { useRef, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ModerationAdapter } from './moderation';

export type ModerationScope = Readonly<{
  serverId: string;
  adapter: ModerationAdapter;
  enabled: boolean;
  sessionKey: string | null;
  version: number;
}>;
export type ScopeRef = Readonly<{ current: ModerationScope }>;
export function moderationSessionKey(): string | null {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\0${identity.sessionId}` : null;
}
/** A same-login renewal keeps observations; replacing the login or server retires
 * all pending work. This check also protects against adapters ignoring abort.
 */
export function currentModerationScope(
  scope: ModerationScope,
  ref: ScopeRef,
): boolean {
  return (
    ref.current === scope &&
    scope.enabled &&
    scope.sessionKey !== null &&
    scope.sessionKey === moderationSessionKey()
  );
}
export function useModerationScope(
  serverId: string,
  adapter: ModerationAdapter,
  enabled: boolean,
) {
  const key = useSyncExternalStore(
    subscribeToSession,
    moderationSessionKey,
    () => null,
  );
  const ref = useRef<ModerationScope>({
    serverId,
    adapter,
    enabled,
    sessionKey: key,
    version: 0,
  });
  const previous = ref.current;
  if (
    previous.serverId !== serverId ||
    previous.adapter !== adapter ||
    previous.enabled !== enabled ||
    previous.sessionKey !== key
  ) {
    ref.current = {
      serverId,
      adapter,
      enabled,
      sessionKey: key,
      version: previous.version + 1,
    };
  }
  return { scope: ref.current, ref };
}
