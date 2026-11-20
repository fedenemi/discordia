import { getActiveSession, subscribeToSession } from './activeSession';
import { isInvalidStoredSession } from './sessionRestoration';

/** Refresh this long before the access token expires. */
export const SESSION_REFRESH_LEAD_MS = 60_000;
/** Back-off between attempts while the outcome of a refresh is unknown. */
export const SESSION_REFRESH_RETRY_MS = [1_000, 2_000, 4_000, 30_000] as const;

export type SessionRefreshOptions = Readonly<{
  /**
   * Rotates the credential and stores the new session (for example
   * `createGatewayRefresh` on Web or `PersistentGatewaySession.refresh` on
   * Android). It must reject when the result is uncertain.
   */
  refresh: () => Promise<unknown>;
  /** Called once when the server rejects the credential: the login is over. */
  onInvalid: () => void;
}>;

export type SessionRefresh = Readonly<{
  /** Begin following the active session. Returns the function that stops it. */
  start(): () => void;
  /** Refresh immediately, joining any refresh already in flight. */
  refreshNow(): Promise<void>;
}>;

/**
 * Keep the short-lived access token fresh for as long as a login exists.
 *
 * Access tokens live at most 15 minutes and the Gateway validates them on every
 * request, while an open `/ws` socket is only checked at its handshake. Without a
 * scheduler every feature would discover expiry on its own through a 401. This
 * owner refreshes once, shortly before expiry, and lets features keep reading the
 * current token from the session store.
 *
 * Two failure kinds must stay distinct. A rejected credential (Gateway 401) ends
 * the login, so `onInvalid` runs and scheduling stops. Anything else (network
 * failure, Gateway 503 because Users is unreachable) leaves validity unknown: the
 * session is kept and the refresh is retried with back-off, because logging the
 * user out during an outage would destroy a credential that is still good.
 *
 * Refresh tokens are single-use, so concurrent callers share one in-flight
 * request instead of racing two rotations. This coordinates one application
 * instance only; it does not arbitrate between browser tabs.
 */
export function createSessionRefresh({
  refresh,
  onInvalid,
}: SessionRefreshOptions): SessionRefresh {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let failures = 0;
  let running = false;

  function clear() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    clear();
    const session = getActiveSession();
    if (!running || !session) return;
    const expiresAt = Date.parse(session.accessTokenExpiresAt);
    const wait = Number.isFinite(expiresAt)
      ? Math.max(0, expiresAt - Date.now() - SESSION_REFRESH_LEAD_MS)
      : 0;
    timer = setTimeout(() => void refreshNow(), wait);
  }

  function retryLater() {
    clear();
    const step = Math.min(failures, SESSION_REFRESH_RETRY_MS.length) - 1;
    timer = setTimeout(() => void refreshNow(), SESSION_REFRESH_RETRY_MS[step]);
  }

  function refreshNow(): Promise<void> {
    inFlight ??= Promise.resolve()
      .then(refresh)
      .then(
        () => {
          failures = 0;
          // A successful refresh stores a new session, which reschedules through
          // the store subscription; schedule here too for owners not yet started.
          schedule();
        },
        (error: unknown) => {
          if (isInvalidStoredSession(error)) {
            clear();
            onInvalid();
            return;
          }
          failures += 1;
          if (running) retryLater();
        },
      )
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }

  function start() {
    running = true;
    const unsubscribe = subscribeToSession(() => {
      // A new token is a fresh deadline; a cleared session cancels the timer.
      if (!inFlight) schedule();
    });
    schedule();
    return () => {
      running = false;
      unsubscribe();
      clear();
    };
  }

  return { start, refreshNow };
}
