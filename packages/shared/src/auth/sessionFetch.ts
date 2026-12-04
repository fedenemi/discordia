import { getActiveSession } from './activeSession';

/** The Gateway's error code for a missing, expired or revoked session. */
const INVALID_SESSION_CODE = 'invalid_session';

export type SessionFetchOptions = Readonly<{
  /**
   * Renews the session and settles whether or not it worked, joining a renewal
   * that is already running (`SessionRefresh.refreshNow`). When the credential
   * is rejected it ends the login, which is how a failed request becomes the
   * sign-in screen.
   */
  refreshNow: () => Promise<void>;
  fetch?: typeof fetch;
}>;

function bearerToken(init: RequestInit | undefined): string | undefined {
  const value = new Headers(init?.headers).get('Authorization');
  return value?.startsWith('Bearer ') ? value.slice(7) : undefined;
}

/**
 * Only the Gateway's own `401 invalid_session` says the session is over. Users
 * also answers 401 to a wrong current password or second-factor code, and those
 * must reach the form that asked instead of renewing or ending the login.
 */
async function rejectsSession(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const body: unknown = await response.clone().json();
    return (
      typeof body === 'object' &&
      body !== null &&
      'code' in body &&
      body.code === INVALID_SESSION_CODE
    );
  } catch {
    return false;
  }
}

/**
 * Build the `fetch` that feature adapters use for authenticated Gateway calls.
 *
 * Without it a revoked or expired session is only discovered by the scheduled
 * renewal, up to fourteen minutes later; until then every feature shows its own
 * inline error and the user stays inside a workspace that no longer works. Each
 * adapter already accepts a `fetch`, so the platform injects this one instead
 * of every adapter repeating the rule.
 *
 * On `401 invalid_session` the session is renewed once. A rejected credential
 * ends the login inside `refreshNow`, and the original response is returned so
 * the adapter still reports its usual error. A renewed session repeats the
 * request once with the new token: the Gateway refused the first one before
 * any service saw it, so repeating a write cannot apply it twice.
 *
 * Requests that fail together share one renewal. The refresh token is
 * single-use, so `refreshNow` must be single-flight, and a request whose token
 * was already replaced while it was in flight skips the renewal and only
 * repeats itself. The repeat happens only for the same login: a response that
 * arrives after logout or after another account signed in is returned as it
 * is, never replayed under a different identity.
 */
export function createSessionFetch({
  refreshNow,
  fetch: fetchImplementation = globalThis.fetch,
}: SessionFetchOptions): typeof fetch {
  return async (input, init) => {
    const before = getActiveSession();
    const response = await fetchImplementation(input, init);
    const sent = bearerToken(init);
    if (!before || sent !== before.accessToken) return response;
    if (!(await rejectsSession(response))) return response;

    const sameLogin = () => {
      const { userId, sessionId } = getActiveSession()?.identity ?? {};
      return (
        userId === before.identity.userId &&
        sessionId === before.identity.sessionId
      );
    };
    if (!sameLogin()) return response;
    if (getActiveSession()?.accessToken === sent) await refreshNow();
    const renewed = getActiveSession()?.accessToken;
    if (!sameLogin() || !renewed || renewed === sent) return response;
    if (init?.signal?.aborted) return response;

    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${renewed}`);
    return fetchImplementation(input, { ...init, headers });
  };
}
