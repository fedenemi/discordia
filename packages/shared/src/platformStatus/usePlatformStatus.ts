import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import type { PlatformSnapshot } from './contract';
import type { PlatformStatusReader } from './gateway';

type Result = {
  key: string;
  cursor: string | null;
  snapshot?: PlatformSnapshot;
  failed: boolean;
  stale: boolean;
};
type PollScope = {
  key: string;
  token?: string;
  visible: boolean;
  cursor: string | null;
  attempt: number;
};

/** One foreground poll loop per login/page. Cancellation retires both the request
 * and timer; slow reads cannot overlap or publish after the scope changes. */
function useStatusPolling(
  reader: PlatformStatusReader,
  { key, token, visible, cursor, attempt }: PollScope,
) {
  const [result, setResult] = useState<Result>({
    key: '',
    cursor: null,
    failed: false,
    stale: true,
  });
  useEffect(() => {
    setResult((previous) => ({ ...previous, stale: true }));
    if (!key || !visible) return;
    return startPolling(reader, key, cursor, setResult);
  }, [reader, key, token, visible, cursor, attempt]);
  return result.key === key && result.cursor === cursor ? result : undefined;
}

/** Reuse session renewal; a new token refreshes the read without becoming a new
 * login. A replacement login immediately hides old notices and resets pagination. */
export function usePlatformStatus(
  reader: PlatformStatusReader,
  visible: boolean,
) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const key = session
    ? `${session.identity.userId}:${session.identity.sessionId}`
    : '';
  const [page, setPage] = useState<{ key: string; cursor: string | null }>({
    key: '',
    cursor: null,
  });
  const cursor = page.key === key ? page.cursor : null;
  const [attempt, setAttempt] = useState(0);
  const current = useStatusPolling(reader, {
    key,
    token: session?.accessToken,
    visible,
    cursor,
    attempt,
  });
  return {
    authenticated: !!key,
    sessionKey: key,
    snapshot: current?.snapshot,
    failed: current?.failed ?? false,
    stale: !visible || (current?.stale ?? true),
    cursor,
    refresh: () => setAttempt((value) => value + 1),
    first: () => setPage({ key, cursor: null }),
    next: () => {
      if (current?.snapshot?.next_cursor)
        setPage({ key, cursor: current.snapshot.next_cursor });
    },
  };
}

function startPolling(
  reader: PlatformStatusReader,
  key: string,
  cursor: string | null,
  setResult: React.Dispatch<React.SetStateAction<Result>>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let retired = false;
  const read = async () => {
    try {
      const snapshot = await reader(cursor, controller.signal);
      if (!retired)
        setResult({ key, cursor, snapshot, failed: false, stale: false });
    } catch {
      if (!retired)
        setResult((previous) => ({
          key,
          cursor,
          failed: true,
          stale: true,
          snapshot:
            previous.key === key && previous.cursor === cursor
              ? previous.snapshot
              : undefined,
        }));
    } finally {
      if (!retired) timer = setTimeout(() => void read(), 30_000);
    }
  };
  void read();
  return () => {
    retired = true;
    controller.abort();
    clearTimeout(timer);
  };
}
