import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import { subscribeToProfileRefresh } from '../profile/profileRefresh';
import type { RefreshSessionHandler } from '../auth/gatewayLogin';
import {
  VOICE_WATCH_PAGE_SIZE,
  type VoiceChannelPresence,
  type VoicePresenceAdapter,
} from './voicePresence';

const noRefresh: RefreshSessionHandler = async () => {};
type PresencePage = {
  owner: string;
  channels: Record<string, VoiceChannelPresence>;
};
const emptyPage: PresencePage = { owner: '', channels: {} };

/** Page only voice channels so text navigation remains available at every group. */
function useVoiceChannelPage(channelIds: readonly string[]) {
  const [page, setPage] = useState(0);
  const allIds = [...new Set(channelIds)];
  const pageCount = Math.max(
    1,
    Math.ceil(allIds.length / VOICE_WATCH_PAGE_SIZE),
  );
  const currentPage = Math.min(page, pageCount - 1);
  const visibleIds = allIds.slice(
    currentPage * VOICE_WATCH_PAGE_SIZE,
    (currentPage + 1) * VOICE_WATCH_PAGE_SIZE,
  );
  return { visibleIds, page: currentPage, pageCount, setPage };
}

/**
 * Presence belongs to the visible server navigation and current login identity.
 * Reconnect with fresh watches, never a presence replay cursor. Dropped connections
 * clear rosters immediately; bounded backoff retries only while this view is active.
 * A 50-channel page respects the server's subscription limit without hiding overflow.
 */
export function useVoicePresence(
  serverId: string,
  channelIds: readonly string[],
  adapter?: VoicePresenceAdapter,
  refreshSession: RefreshSessionHandler = noRefresh,
  enabled = true,
) {
  const session = useSyncExternalStore(subscribeToSession, getSessionState);
  const identity = session.session?.identity;
  const sessionKey = identity
    ? `${identity.userId}:${identity.sessionId}`
    : session.user?.email;
  const pagination = useVoiceChannelPage(channelIds);
  const visibleKey = pagination.visibleIds.join(',');
  const owner = `${serverId}:${sessionKey}:${visibleKey}:${enabled}`;
  const [result, setResult] = useState(emptyPage);
  const [retryCount, setRetryCount] = useState(0);
  useEffect(() => {
    if (!adapter || !enabled || !visibleKey || !sessionKey) {
      setResult(emptyPage);
      return;
    }
    return observePage(
      owner,
      serverId,
      visibleKey.split(','),
      adapter,
      refreshSession,
      setResult,
    );
  }, [
    adapter,
    enabled,
    owner,
    serverId,
    visibleKey,
    refreshSession,
    retryCount,
    sessionKey,
  ]);
  const channels =
    result.owner === owner && adapter && enabled ? result.channels : {};
  return {
    channels,
    ...pagination,
    retry: () => setRetryCount((value) => value + 1),
  };
}

function observePage(
  owner: string,
  serverId: string,
  channelIds: readonly string[],
  adapter: VoicePresenceAdapter,
  refreshSession: RefreshSessionHandler,
  update: (value: PresencePage) => void,
) {
  let disposed = false;
  let attempt: AbortController;
  let timer: ReturnType<typeof setTimeout>;
  let failures = 0;
  let channels: Record<string, VoiceChannelPresence> = {};
  let metadata: void | Readonly<{ refreshProfiles(force?: boolean): void }>;
  const unsubscribe = subscribeToProfileRefresh((force) =>
    metadata?.refreshProfiles(force),
  );
  const publish = () => update({ owner, channels: { ...channels } });
  const connect = () => {
    if (disposed) return;
    const controller = new AbortController();
    attempt = controller;
    channels = emptyChannels(channelIds, 'loading');
    publish();
    metadata = adapter.watch({
      serverId,
      channelIds,
      refreshSession,
      signal: controller.signal,
      onChannel: (id, state) => {
        if (disposed || controller.signal.aborted || !channelIds.includes(id))
          return;
        channels[id] = state;
        publish();
      },
      onDisconnected: () => {
        if (disposed || controller.signal.aborted) return;
        controller.abort();
        channels = emptyChannels(channelIds, 'error');
        publish();
        timer = setTimeout(connect, Math.min(1000 * 2 ** failures++, 15_000));
      },
    });
  };
  connect();
  return () => {
    disposed = true;
    unsubscribe();
    attempt?.abort();
    clearTimeout(timer);
  };
}

/** Both new admission and connection loss remove any prior participant data. */
function emptyChannels(
  ids: readonly string[],
  status: 'loading' | 'error',
): Record<string, VoiceChannelPresence> {
  return Object.fromEntries(
    ids.map((id) => [id, { status, participants: [] }]),
  );
}
