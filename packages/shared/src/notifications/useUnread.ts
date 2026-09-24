import { useCallback, useEffect, useState } from 'react';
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
  const serverKey = serverIds.join('\u0000');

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
      setSnapshots((current) => {
        const next: Record<string, ServerUnreadSnapshot> = {};
        results.forEach((result, index) => {
          const id = ids[index];
          if (result.status === 'fulfilled') next[id] = result.value;
          else if (current[id]) next[id] = current[id];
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

  return {
    snapshots,
    loading,
    error,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
  };
}
