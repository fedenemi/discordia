import {
  effectiveNotificationMode,
  notificationModeStable,
  parseNotificationPreferences,
  type NotificationMode,
} from './notificationPreferences';
import { useEffect, useRef, useState } from 'react';
import { getActiveSession } from '../auth/activeSession';
import { useOptionalNotificationSession } from './notificationSession';
import type {
  NotificationAlertState,
  ServerUnreadSnapshot,
  UnreadAdapter,
} from './unread';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sequence = /^(0|[1-9][0-9]{0,18})$/;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Missing metadata supports an older API. Malformed metadata never enables an alert. */
export function parseNotificationAlertState(
  value: unknown,
): NotificationAlertState | undefined {
  if (
    !record(value) ||
    typeof value.membership_id !== 'string' ||
    !uuid.test(value.membership_id) ||
    typeof value.server_muted !== 'boolean' ||
    !Array.isArray(value.muted_channel_ids) ||
    value.muted_channel_ids.length > 10_000 ||
    !value.muted_channel_ids.every(
      (id) => typeof id === 'string' && uuid.test(id),
    ) ||
    !record(value.channel_sequences) ||
    Object.keys(value.channel_sequences).length > 10_000
  )
    return undefined;
  if (new Set(value.muted_channel_ids).size !== value.muted_channel_ids.length)
    return undefined;
  for (const [id, seq] of Object.entries(value.channel_sequences)) {
    if (
      !uuid.test(id) ||
      typeof seq !== 'string' ||
      !sequence.test(seq) ||
      BigInt(seq) > 9223372036854775807n
    )
      return undefined;
  }
  let preferences;
  try {
    preferences = parseNotificationPreferences(value);
  } catch {
    return undefined;
  }
  return {
    ...(preferences ? { preferences } : {}),
    membershipId: value.membership_id,
    serverMuted: value.server_muted,
    mutedChannelIds: value.muted_channel_ids as string[],
    channelSequences: value.channel_sequences as Record<string, string>,
  };
}

/** Compare only successful live invalidation reads. Membership changes and first observations
 * establish baselines; read-progress changes cannot advance activity. One notice may represent
 * coalesced messages. The backend snapshot owns muting, including server-over-channel priority.
 */
export function hasNewNotificationActivity(
  previous: ServerUnreadSnapshot | undefined,
  next: ServerUnreadSnapshot,
): boolean {
  const before = previous?.alertState;
  const after = next.alertState;
  if (
    !before ||
    !after ||
    before.membershipId !== after.membershipId ||
    before.serverMuted ||
    after.serverMuted
  )
    return false;
  return next.unreadChannelIds.some(
    (id) =>
      notificationModeStable(before, after, id) &&
      effectiveNotificationMode(after.preferences, id) === 'all' &&
      !before.mutedChannelIds.includes(id) &&
      !after.mutedChannelIds.includes(id) &&
      before.channelSequences[id] !== undefined &&
      after.channelSequences[id] !== undefined &&
      BigInt(after.channelSequences[id]) > BigInt(before.channelSequences[id]),
  );
}

/** Server state remains authoritative. A failed or retired write never changes the checkbox. */
export function useNotificationMutes(
  serverId: string,
  suppliedAdapter?: UnreadAdapter,
) {
  const session = useOptionalNotificationSession();
  const adapter = suppliedAdapter ?? session?.muteAdapter;
  const alertState = session?.snapshots[serverId]?.alertState;
  const identity = getActiveSession()?.identity;
  const key = `${identity?.userId}:${identity?.sessionId}:${serverId}`;
  const request = useMuteWriteState(
    key,
    alertState,
    session?.scopeHealth[serverId],
    session?.error,
  );
  // One command slot covers both mute and mode writes, including calls within the same render.
  const write = (
    operation: ((signal: AbortSignal) => Promise<void>) | undefined,
  ) => {
    if (!alertState || !operation || request.pending || request.current.current)
      return Promise.resolve();
    return writeMute(request, operation, () => session?.invalidate(serverId));
  };
  return {
    alertState,
    refresh: () => session?.invalidate(serverId),
    pending: request.pending,
    error: request.error,
    available: !!(alertState && adapter?.setMute),
    preferencesAvailable: !!(alertState?.preferences && adapter?.setPreference),
    setPreference: (
      channelId: string | undefined,
      mode: NotificationMode | null,
    ) =>
      write(
        alertState?.preferences && adapter?.setPreference
          ? (signal) =>
              adapter.setPreference!(serverId, channelId, mode, signal)
          : undefined,
      ),
    setMuted: (channelId: string | undefined, muted: boolean) =>
      write(
        adapter?.setMute
          ? (signal) => adapter.setMute!(serverId, channelId, muted, signal)
          : undefined,
      ),
  };
}

/** Retire in-flight mutations with their login/scope, and wait for the authoritative reread. */
function useMuteWriteState(
  key: string,
  snapshot: NotificationAlertState | undefined,
  health: string | undefined,
  readError: string | undefined,
) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const awaitingSnapshot = useRef(false);
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;
  const snapshotBeforeRefresh = useRef(snapshot);
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (
      awaitingSnapshot.current &&
      ((snapshot !== undefined && snapshot !== snapshotBeforeRefresh.current) ||
        (health !== 'recovering' && health !== 'loading'))
    ) {
      awaitingSnapshot.current = false;
      setPending(false);
    }
  }, [snapshot, health, readError]);
  useEffect(() => {
    awaitingSnapshot.current = false;
    setPending(false);
    setError('');
    return () => {
      current.current?.abort();
      current.current = undefined;
    };
  }, [key]);
  const state = {
    pending,
    error,
    setPending,
    setError,
    awaitingSnapshot,
    current,
    latestSnapshot,
    snapshotBeforeRefresh,
  };
  useMuteWriteDeadline(key, state);
  return state;
}

/** Bound both transport and reconciliation so feed recovery cannot lock personal settings. */
function useMuteWriteDeadline(
  key: string,
  state: ReturnType<typeof useMuteWriteState>,
) {
  const { pending, current, awaitingSnapshot, setPending, setError } = state;
  // A live-feed recovery may never settle after the HTTP write committed.
  // Release the controls with explicit uncertainty instead of claiming success;
  // the last authoritative snapshot remains displayed until recovery completes.
  useEffect(() => {
    if (!pending) return;
    const timeout = setTimeout(() => {
      current.current?.abort();
      current.current = undefined;
      awaitingSnapshot.current = false;
      setPending(false);
      setError(
        'No pudimos confirmar el cambio. Actualizá las preferencias antes de reintentar.',
      );
    }, 10_000);
    return () => clearTimeout(timeout);
  }, [pending, key]);
}

/** Reconcile after uncertain transport failure as well as success; a commit may precede disconnect. */
async function writeMute(
  state: ReturnType<typeof useMuteWriteState>,
  write: (signal: AbortSignal) => Promise<void>,
  refresh: () => void,
) {
  const controller = new AbortController();
  state.current.current = controller;
  state.setPending(true);
  state.setError('');
  try {
    await write(controller.signal);
    state.snapshotBeforeRefresh.current = state.latestSnapshot.current;
    state.awaitingSnapshot.current = true;
  } catch {
    if (!controller.signal.aborted) {
      state.setPending(false);
      state.setError('No pudimos confirmar el cambio. Volvé a intentarlo.');
    }
  } finally {
    if (!controller.signal.aborted) {
      state.current.current = undefined;
      refresh();
    }
  }
}
