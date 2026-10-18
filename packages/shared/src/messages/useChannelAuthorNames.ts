import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { ChannelMessage } from './channelMessages';

function loginKey(): string | null {
  const session = getActiveSession();
  return session
    ? `${session.identity.userId}:${session.identity.sessionId}`
    : null;
}

function authorKey(messages: readonly ChannelMessage[]): string {
  const authors = messages
    .filter((message) => !message.own)
    .map((message) => message.authorId);
  return JSON.stringify([...new Set(authors)].sort());
}

/**
 * Enrich displayed senders through the existing bounded Users name lookup.
 * Names and unknown-profile results stay only in this channel/login scope, so
 * repeated messages do not request the same author again. Cleanup cancels reads
 * and rejects late responses on navigation, reader replacement or logout. A
 * failed lookup leaves message delivery usable with the platform's fallback;
 * another author-list change can retry it without polling or a global cache.
 */
export function useChannelAuthorNames(
  serverId: string,
  channelId: string,
  messages: readonly ChannelMessage[],
  reader?: ProfileNamesReader,
): ReadonlyMap<string, string> {
  const sessionKey = useSyncExternalStore(
    subscribeToSession,
    loginKey,
    () => null,
  );
  const scope = useMemo(
    () => ({ names: new Map<string, string>(), checked: new Set<string>() }),
    [serverId, channelId, reader, sessionKey],
  );
  const [result, setResult] = useState({ scope, names: scope.names });
  const authorsKey = authorKey(messages);
  useEffect(() => {
    if (!reader || !sessionKey) return;
    const authors: string[] = JSON.parse(authorsKey);
    const missing = authors.filter((id) => !scope.checked.has(id));
    if (!missing.length) return;
    const controller = new AbortController();
    void reader(missing, controller.signal).then(
      (names) => {
        if (controller.signal.aborted) return;
        for (const id of missing) {
          scope.checked.add(id);
          const name = names.get(id);
          if (name) scope.names.set(id, name);
        }
        setResult({ scope, names: new Map(scope.names) });
      },
      () => {
        // Name enrichment is optional; retain the sender fallback.
      },
    );
    return () => controller.abort();
  }, [authorsKey, reader, scope, sessionKey]);
  return result.scope === scope ? result.names : scope.names;
}
