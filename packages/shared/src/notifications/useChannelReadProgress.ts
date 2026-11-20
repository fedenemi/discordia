import { useEffect, useRef } from 'react';

import { getActiveSession } from '../auth/activeSession';
import { useOptionalNotificationSession } from './notificationSession';
import type { UnreadAdapter } from './unread';

type Progress = { key: string; marked: number; pending: boolean };

function progressKey(serverId: string, channelId: string): string {
  const identity = getActiveSession()?.identity;
  return [identity?.userId, identity?.sessionId, serverId, channelId].join(':');
}

/**
 * Report how far the user has read a channel.
 *
 * `sequence` is the highest contiguous message the conversation shows, and
 * `active` says the user can actually see it (the conversation is at its newest
 * message and the app is focused). Progress only moves forward: one request is
 * in flight per channel, a newer sequence that arrives meanwhile is sent when it
 * settles, and a failed write is retried by the next change rather than in a
 * loop. A confirmed write invalidates the server's unread snapshot so the
 * badges update without waiting for the live channel.
 *
 * Nothing is sent when the unread service is unavailable (no adapter or no
 * `markChannel`), so callers do not need to gate this hook on a feature flag.
 */
export function useChannelReadProgress(
  serverId: string,
  channelId: string,
  sequence: number | undefined,
  active: boolean,
  suppliedAdapter?: UnreadAdapter,
): void {
  const session = useOptionalNotificationSession();
  const adapter = suppliedAdapter ?? session?.muteAdapter;
  const invalidate = session?.invalidate;
  const progress = useRef<Progress>({ key: '', marked: 0, pending: false });
  const latest = useRef(0);

  useEffect(() => {
    const key = progressKey(serverId, channelId);
    if (progress.current.key !== key) {
      progress.current = { key, marked: 0, pending: false };
      latest.current = 0;
    }
    const mark = adapter?.markChannel;
    if (!mark || !active || sequence === undefined || sequence <= 0) return;
    latest.current = Math.max(latest.current, sequence);
    const controller = new AbortController();

    async function flush(): Promise<void> {
      const state = progress.current;
      const target = latest.current;
      if (state.key !== key || state.pending || target <= state.marked) return;
      state.pending = true;
      try {
        const confirmed = await mark!(
          serverId,
          channelId,
          target,
          controller.signal,
        );
        if (progress.current !== state) return;
        state.marked = Math.max(state.marked, confirmed, target);
        invalidate?.(serverId);
      } catch {
        // Left unmarked: the next visible message or focus change retries.
        state.pending = false;
        return;
      }
      state.pending = false;
      // A newer sequence may have arrived while this write was in flight.
      if (progress.current === state && !controller.signal.aborted) {
        await flush();
      }
    }

    void flush();
    return () => controller.abort();
  }, [serverId, channelId, sequence, active, adapter, invalidate]);
}
