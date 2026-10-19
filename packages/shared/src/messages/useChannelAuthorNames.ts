import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type {
  ProfileNamesReader,
  ProfileSummariesReader,
  ProfileSummary,
} from '../profile/gatewayProfileNames';
import { subscribeToProfileRefresh } from '../profile/profileRefresh';
import type { ChannelMessage } from './channelMessages';

function loginKey(): string | null {
  const session = getActiveSession();
  return session
    ? `${session.identity.userId}:${session.identity.sessionId}`
    : null;
}

/** Enrichment belongs to this channel/login, never individual message rows.
 * Retain known and missing results for represented authors. New history requests
 * only unresolved IDs; explicit refresh rereads them without touching message
 * delivery. Cancellation and login fencing protect navigation/logout even if
 * an adapter ignores abort. Failed refreshes retain the last successful snapshot.
 */
export function useChannelAuthorSummaries(
  serverId: string,
  channelId: string,
  messages: readonly ChannelMessage[],
  reader?: ProfileSummariesReader,
): ReadonlyMap<string, ProfileSummary> {
  const sessionKey = useSyncExternalStore(
    subscribeToSession,
    loginKey,
    () => null,
  );
  const scope = useMemo(
    () => ({
      profiles: new Map<string, ProfileSummary>(),
      checked: new Set<string>(),
      revision: 0,
      refreshing: false,
    }),
    [serverId, channelId, reader, sessionKey],
  );
  const [result, setResult] = useState({ scope, profiles: scope.profiles });
  const revision = useProfileRefreshRevision(scope);
  const authorsKey = JSON.stringify(
    [...new Set(messages.map((message) => message.authorId))].sort(),
  );
  useEffect(() => {
    if (!reader || !sessionKey) return;
    return loadAuthors(
      scope,
      JSON.parse(authorsKey),
      revision,
      reader,
      sessionKey,
      () => setResult({ scope, profiles: new Map(scope.profiles) }),
    );
  }, [authorsKey, reader, scope, sessionKey, revision]);
  return result.scope === scope ? result.profiles : scope.profiles;
}

type AuthorScope = {
  profiles: Map<string, ProfileSummary>;
  checked: Set<string>;
  revision: number;
  refreshing: boolean;
};

/** Coalesce focus while a refresh is pending; a committed profile edit supersedes it. */
function useProfileRefreshRevision(scope: AuthorScope) {
  const [revision, refresh] = useState(0);
  useEffect(
    () =>
      subscribeToProfileRefresh((force) => {
        if (force || !scope.refreshing) refresh((value) => value + 1);
      }),
    [scope],
  );
  return revision;
}

/** Own one cancellable read and apply only results for the captured login. */
function loadAuthors(
  scope: AuthorScope,
  authors: string[],
  revision: number,
  reader: ProfileSummariesReader,
  sessionKey: string,
  publish: () => void,
) {
  const represented = new Set(authors);
  for (const id of scope.checked)
    if (!represented.has(id)) {
      scope.checked.delete(id);
      scope.profiles.delete(id);
    }
  const ids = authors.filter(
    (id) => revision !== scope.revision || !scope.checked.has(id),
  );
  if (!ids.length) return;
  const controller = new AbortController();
  scope.refreshing = revision !== scope.revision;
  void reader(ids, controller.signal).then(
    (profiles) => {
      if (controller.signal.aborted || loginKey() !== sessionKey) return;
      for (const id of ids) {
        scope.checked.add(id);
        const profile = profiles.get(id);
        if (profile) scope.profiles.set(id, profile);
        else scope.profiles.delete(id);
      }
      scope.refreshing = false;
      scope.revision = revision;
      publish();
    },
    () => {
      if (!controller.signal.aborted) scope.refreshing = false;
      /* Optional metadata must not interrupt message delivery. */
    },
  );
  return () => {
    controller.abort();
    scope.refreshing = false;
  };
}

/** Preserve name-only consumers while sharing the same channel lifecycle owner. */
export function useChannelAuthorNames(
  serverId: string,
  channelId: string,
  messages: readonly ChannelMessage[],
  reader?: ProfileNamesReader,
): ReadonlyMap<string, string> {
  const summaries = useMemo<ProfileSummariesReader | undefined>(
    () =>
      reader &&
      (async (ids, signal) =>
        new Map(
          [...(await reader(ids, signal))].map(([id, displayName]) => [
            id,
            { displayName, avatarUrl: null },
          ]),
        )),
    [reader],
  );
  const profiles = useChannelAuthorSummaries(
    serverId,
    channelId,
    messages.filter((message) => !message.own),
    summaries,
  );
  return useMemo(
    () =>
      new Map([...profiles].map(([id, profile]) => [id, profile.displayName])),
    [profiles],
  );
}
