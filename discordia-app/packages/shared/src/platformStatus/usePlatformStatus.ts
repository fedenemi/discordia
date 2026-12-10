import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import { useLiveRefresh, useLiveStatus } from '../live/LiveGatewayProvider';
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

/** Event that Users sends to every session when an incident is published or resolved. */
export const PLATFORM_STATUS_CHANGED = 'platform.status.changed';

/** Waits before re-reading after a failed read; a successful read schedules nothing. */
export const PLATFORM_STATUS_RETRY_DELAYS_MS: readonly number[] = [
  2_000, 5_000, 15_000, 30_000, 60_000,
];

/** One read per login/page and per cause. Cancellation retires both the request
 * and any failure retry; slow reads cannot overlap or publish after the scope changes. */
function useStatusReads(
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
    return startReading(reader, key, cursor, setResult);
  }, [reader, key, token, visible, cursor, attempt]);
  return result.key === key && result.cursor === cursor ? result : undefined;
}

/** Reuse session renewal; a new token refreshes the read without becoming a new
 * login. A replacement login immediately hides old notices and resets pagination.
 *
 * The status is read when the user signs in, when the page becomes visible again
 * and when Users announces a change over the session socket (or that socket asks
 * for a re-read after reconnecting). Nothing is read on an interval: an unchanged
 * status costs no requests. Only a failed read is retried, with backoff.
 *
 * It is also read once when the session socket drops. An incident is the likely
 * cause, and this authenticated read is what tells a revoked session from a
 * network cut: Communications closes a revoked session's sockets and a browser
 * cannot see why the next handshake is refused, but the Gateway answers this
 * request with `401 invalid_session`, which the platform's session-aware
 * `fetch` turns into the sign-in screen. Renewing the token on every drop
 * instead would spend a single-use refresh token on each network cut. */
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
  useLiveRefresh([PLATFORM_STATUS_CHANGED], () =>
    setAttempt((value) => value + 1),
  );
  const reconnecting = useLiveStatus() === 'reconnecting';
  useEffect(() => {
    if (reconnecting) setAttempt((value) => value + 1);
  }, [reconnecting]);
  const current = useStatusReads(reader, {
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

function startReading(
  reader: PlatformStatusReader,
  key: string,
  cursor: string | null,
  setResult: React.Dispatch<React.SetStateAction<Result>>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retired = false;
  let failures = 0;
  const read = async () => {
    try {
      const snapshot = await reader(cursor, controller.signal);
      if (!retired)
        setResult({ key, cursor, snapshot, failed: false, stale: false });
    } catch {
      if (retired) return;
      if (failures < PLATFORM_STATUS_RETRY_DELAYS_MS.length) {
        timer = setTimeout(
          () => void read(),
          PLATFORM_STATUS_RETRY_DELAYS_MS[failures],
        );
        failures += 1;
      }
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
    }
  };
  void read();
  return () => {
    retired = true;
    controller.abort();
    clearTimeout(timer);
  };
}
