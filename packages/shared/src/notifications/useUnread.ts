import { useCallback, useEffect, useRef, useState } from 'react';
import {
  unreadErrorMessage,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';

export function useServerUnreadSnapshots(
  serverIds: readonly string[],
  adapter?: UnreadAdapter,
) {
  const [snapshots, setSnapshots] = useState<
    Readonly<Record<string, ServerUnreadSnapshot>>
  >({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [markingAll, setMarkingAll] = useState(false);
  const [markAllError, setMarkAllError] = useState('');
  const markController = useRef<AbortController | null>(null);
  const serverKey = serverIds.join('\u0000');

  useEffect(() => () => markController.current?.abort(), []);

  useEffect(() => {
    const ids = serverKey ? serverKey.split('\u0000') : [];
    if (!adapter || ids.length === 0) {
      setSnapshots({});
      setLoading(false);
      setError('');
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void Promise.allSettled(
      ids.map((id) => adapter.readServer(id, controller.signal)),
    ).then((results) => {
      if (controller.signal.aborted) return;
      setSnapshots(() => {
        const next: Record<string, ServerUnreadSnapshot> = {};
        results.forEach((result, index) => {
          const id = ids[index];
          if (result.status === 'fulfilled') next[id] = result.value;
        });
        return next;
      });
      const failed = results.find((result) => result.status === 'rejected');
      setError(
        failed?.status === 'rejected' ? unreadErrorMessage(failed.reason) : '',
      );
      setLoading(false);
    });
    return () => controller.abort();
  }, [adapter, attempt, serverKey]);

  /** Mark-all can commit earlier batches before a later failure. Refresh on both
   * outcomes so the UI reflects server state rather than guessing success.
   */
  const markAll = useCallback(async () => {
    if (!adapter?.markAll || markController.current) return;
    const controller = new AbortController();
    markController.current = controller;
    setMarkingAll(true);
    setMarkAllError('');
    try {
      await adapter.markAll(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setMarkAllError(unreadErrorMessage(error));
    } finally {
      if (markController.current === controller) {
        markController.current = null;
        if (!controller.signal.aborted) {
          setMarkingAll(false);
          setAttempt((value) => value + 1);
        }
      }
    }
  }, [adapter]);

  return {
    snapshots,
    loading,
    error,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
    markingAll,
    markAllError,
    markAll,
  };
}
