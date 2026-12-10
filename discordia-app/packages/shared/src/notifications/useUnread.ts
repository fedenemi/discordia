import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  unreadErrorMessage,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import { useOptionalNotificationSession } from './notificationSession';
import type { NotificationSessionState } from './notificationSession.types';

type LegacyUnreadState = {
  snapshots: Readonly<Record<string, ServerUnreadSnapshot>>;
  loading: boolean;
  error: string;
  retry: () => void;
};

export function useServerUnreadSnapshots(
  serverIds: readonly string[],
  adapter?: UnreadAdapter,
) {
  const session = useOptionalNotificationSession();
  const serverKey = serverIds.join('\u0000');
  const legacy = useLegacySnapshots(serverKey, adapter, session?.retainScopes);
  const markAll = useMarkAll(adapter, legacy.retry);
  return {
    snapshots: session
      ? selectSessionSnapshots(serverKey, session)
      : legacy.snapshots,
    loading: session?.loading ?? legacy.loading,
    error: session?.error ?? legacy.error,
    health:
      session?.health ??
      (legacy.loading ? 'loading' : legacy.error ? 'stale' : 'live'),
    retry: session?.retry ?? legacy.retry,
    markingAll: session?.markingAll ?? markAll.markingAll,
    markAllError: session?.markAllError ?? markAll.markAllError,
    markAll: session?.markAll ?? markAll.markAll,
  };
}

function useLegacySnapshots(
  serverKey: string,
  adapter: UnreadAdapter | undefined,
  retainScopes: NotificationSessionState['retainScopes'] | undefined,
): LegacyUnreadState {
  const [snapshots, setSnapshots] = useState<
    Readonly<Record<string, ServerUnreadSnapshot>>
  >({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ids = serverKey ? serverKey.split('\u0000') : [];
    if (retainScopes) {
      retainScopes(ids);
      return;
    }
    if (!adapter || ids.length === 0) {
      setSnapshots({});
      setLoading(false);
      setError('');
      return;
    }
    return readLegacySnapshots(
      ids,
      adapter,
      setSnapshots,
      setLoading,
      setError,
    );
  }, [adapter, attempt, serverKey, retainScopes]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { snapshots, loading, error, retry };
}

function readLegacySnapshots(
  ids: readonly string[],
  adapter: UnreadAdapter,
  setSnapshots: Dispatch<
    SetStateAction<Readonly<Record<string, ServerUnreadSnapshot>>>
  >,
  setLoading: Dispatch<SetStateAction<boolean>>,
  setError: Dispatch<SetStateAction<string>>,
) {
  const controller = new AbortController();
  setLoading(true);
  setError('');
  void Promise.allSettled(
    ids.map((id) => adapter.readServer(id, controller.signal)),
  ).then((results) => {
    if (controller.signal.aborted) return;
    const next = snapshotsFromResults(ids, results);
    setSnapshots(next);
    setError(errorFromResults(results));
    setLoading(false);
  });
  return () => controller.abort();
}

function snapshotsFromResults(
  ids: readonly string[],
  results: PromiseSettledResult<ServerUnreadSnapshot>[],
) {
  const next: Record<string, ServerUnreadSnapshot> = {};
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') next[ids[index]] = result.value;
  });
  return next;
}

function errorFromResults(results: PromiseSettledResult<unknown>[]) {
  const failed = results.find((result) => result.status === 'rejected');
  return failed?.status === 'rejected' ? unreadErrorMessage(failed.reason) : '';
}

type MarkAllState = {
  markingAll: boolean;
  markAllError: string;
  markAll: () => Promise<void>;
};

function useMarkAll(
  adapter: UnreadAdapter | undefined,
  refresh: () => void,
): MarkAllState {
  const [markingAll, setMarkingAll] = useState(false);
  const [markAllError, setMarkAllError] = useState('');
  const markController = useRef<AbortController | null>(null);
  useEffect(() => () => markController.current?.abort(), []);
  const markAll = useCallback(async () => {
    if (!adapter?.markAll || markController.current) return;
    const controller = new AbortController();
    markController.current = controller;
    setMarkingAll(true);
    setMarkAllError('');
    await runMarkAll(
      adapter,
      controller,
      markController,
      setMarkingAll,
      setMarkAllError,
      refresh,
    );
  }, [adapter, refresh]);
  return { markingAll, markAllError, markAll };
}

/** A bulk write can partially apply, so refresh after every settled, non-aborted request. */
async function runMarkAll(
  adapter: UnreadAdapter,
  controller: AbortController,
  markController: MutableRefObject<AbortController | null>,
  setMarkingAll: Dispatch<SetStateAction<boolean>>,
  setMarkAllError: Dispatch<SetStateAction<string>>,
  refresh: () => void,
) {
  try {
    await adapter.markAll!(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) setMarkAllError(unreadErrorMessage(error));
  } finally {
    if (markController.current === controller) {
      markController.current = null;
      if (!controller.signal.aborted) {
        setMarkingAll(false);
        refresh();
      }
    }
  }
}

function selectSessionSnapshots(
  serverKey: string,
  session: NotificationSessionState,
) {
  const ids = serverKey ? serverKey.split('\u0000') : [];
  return Object.fromEntries(
    ids
      .filter((id) => session.snapshots[id])
      .map((id) => [id, session.snapshots[id]]),
  ) as Readonly<Record<string, ServerUnreadSnapshot>>;
}
