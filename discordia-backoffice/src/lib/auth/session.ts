import { ApiError, gatewayRequest } from '../api/http';
import { apiBaseUrl } from '../config/api';
import { parseSecondFactorChallenge, parseSession, type StaffSession } from './contract';

type SessionState = {
  status:
    'loading' | 'anonymous' | 'challenge' | 'authenticated' | 'denied' | 'unavailable';
  session: StaffSession | null;
  error: string | null;
};

export type SecondFactorMethod = 'totp' | 'recovery';

const markerKey = `discordia-session:${apiBaseUrl}`;
const cookieOptions = { credentials: 'include' as const };

/**
 * Own one browser session, without persisting either credential in Web Storage.
 * Web Locks serialize cookie mutations across same-origin tabs. The storage marker
 * contains only a session ID: it invalidates stale UI after another tab logs in/out,
 * and is never used as proof of identity. Users remains the security authority.
 */
export class SessionStore {
  private state: SessionState = { status: 'loading', session: null, error: null };
  private listeners = new Set<() => void>();
  private refreshPromise: Promise<void> | null = null;
  private generation = 0;
  private initialized = false;
  private observedMarker: string | null = null;
  /**
   * Users' proof that the password step passed, waiting for a second factor. It
   * lives only in this field: never in the published state or in Web Storage.
   * Status `challenge` with `null` here means a verification is in flight.
   */
  private challenge: string | null = null;

  getSnapshot = (): SessionState => this.state;

  subscribe = (listener: () => void) => {
    if (!this.listeners.size) window.addEventListener('storage', this.onStorage);
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) window.removeEventListener('storage', this.onStorage);
    };
  };

  private publish(state: SessionState) {
    // Leaving the code step for any reason abandons its challenge.
    if (state.status !== 'challenge') this.challenge = null;
    this.state = state;
    this.listeners.forEach(listener => listener());
  }

  private onStorage = (event: StorageEvent) => {
    if (event.key !== markerKey && event.key !== null) return;
    const marker = localStorage.getItem(markerKey);
    if (marker === this.observedMarker) return;
    this.observedMarker = marker;
    this.generation += 1;
    this.publish({ status: 'anonymous', session: null, error: 'session_changed' });
  };

  /** Serialize login, refresh and logout; unsupported/insecure browsers fail closed. */
  private async withCookieLock<T>(operation: () => Promise<T>): Promise<T> {
    if (!navigator.locks) throw new ApiError(0, 'browser_unavailable');
    return navigator.locks.request(markerKey, async () => {
      // Read/write before sending credentials so disabled storage cannot strand a new login.
      this.observedMarker = localStorage.getItem(markerKey);
      localStorage.setItem(markerKey, this.observedMarker ?? '');
      return operation();
    });
  }

  private markSession(sessionId: string | null) {
    const marker = sessionId ?? crypto.randomUUID();
    localStorage.setItem(markerKey, marker);
    this.observedMarker = marker;
  }

  start = async () => {
    if (this.initialized) return;
    this.initialized = true;
    await this.renew();
  };

  retry = async () => {
    this.publish({ ...this.state, status: 'loading', error: null });
    await this.renew();
  };

  /** One in-flight refresh per tab also coalesces StrictMode's repeated startup effect. */
  renew = (): Promise<void> => {
    if (this.refreshPromise) return this.refreshPromise;
    const generation = this.generation;
    this.refreshPromise = this.refresh(generation).finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  };

  private async refresh(generation: number): Promise<void> {
    try {
      await this.withCookieLock(async () => {
        if (generation !== this.generation) return;
        try {
          const body = await gatewayRequest('/v1/users/sessions/refresh', {
            ...cookieOptions,
            method: 'POST',
          });
          if (generation !== this.generation) return;
          await this.acceptSession(parseSession(body), generation);
        } catch (error) {
          if (generation === this.generation) this.handleRefreshFailure(error);
        }
      });
    } catch (error) {
      if (generation === this.generation) this.handleRefreshFailure(error);
    }
  }

  private handleRefreshFailure(error: unknown) {
    if (this.state.status === 'denied') {
      failureCode(error);
      this.publish({ status: 'denied', session: null, error: 'logout_failed' });
    } else if (error instanceof ApiError && error.status === 401) {
      this.markSession(null);
      this.publish({ status: 'anonymous', session: null, error: null });
    } else {
      // Preserve the existing access credential on transport/configuration failures.
      this.publish({ ...this.state, status: 'unavailable', error: failureCode(error) });
    }
  }

  /** is_staff guides this interface; it cannot authorize any downstream API operation. */
  private async acceptSession(session: StaffSession, generation: number) {
    if (!session.isStaff) {
      this.markSession(null);
      this.publish({ status: 'denied', session: null, error: 'staff_required' });
      await gatewayRequest('/v1/users/sessions/current', {
        ...cookieOptions,
        method: 'DELETE',
      });
      if (generation === this.generation) {
        this.publish({ status: 'denied', session: null, error: 'staff_required' });
      }
      return;
    }
    this.markSession(session.sessionId);
    this.publish({ status: 'authenticated', session, error: null });
  }

  signIn = async (email: string, password: string) => {
    const generation = ++this.generation;
    this.publish({ status: 'loading', session: null, error: null });
    try {
      await this.withCookieLock(async () => {
        if (generation !== this.generation) return;
        const body = await gatewayRequest('/v1/users/sessions', {
          ...cookieOptions,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, refresh_token_delivery: 'cookie' }),
        });
        if (generation !== this.generation) return;
        const challenge = parseSecondFactorChallenge(body);
        if (challenge === null) {
          await this.acceptSession(parseSession(body), generation);
          return;
        }
        // No session or cookie exists yet: Users creates them after the second factor.
        this.challenge = challenge;
        this.publish({ status: 'challenge', session: null, error: null });
      });
    } catch (error) {
      if (generation !== this.generation) return;
      const denied = this.state.status === 'denied';
      this.publish({
        status: denied ? 'denied' : 'anonymous',
        session: null,
        error: denied ? 'logout_failed' : failureCode(error),
      });
    }
  };

  /**
   * Exchange the pending challenge and exactly one factor for the session. The
   * challenge is taken before the request so two submissions cannot race for a
   * single-use proof. Users counts failed codes per challenge: only a rejected
   * code, or a Gateway rate limit Users never saw, gives the challenge back for
   * another attempt. Any other failure is final or has an unknown outcome and
   * requires a new password login; the request is never replayed because it may
   * already have created the session. The staff check is the one every login uses.
   */
  completeSecondFactor = async (method: SecondFactorMethod, code: string) => {
    const challenge = this.challenge;
    if (challenge === null) return;
    this.challenge = null;
    const generation = ++this.generation;
    this.publish({ status: 'challenge', session: null, error: null });
    try {
      await this.withCookieLock(async () => {
        if (generation !== this.generation) return;
        const factor = method === 'totp' ? { totp_code: code } : { recovery_code: code };
        const body = await gatewayRequest('/v1/users/sessions/two-factor', {
          ...cookieOptions,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge, ...factor }),
        });
        if (generation === this.generation)
          await this.acceptSession(parseSession(body), generation);
      });
    } catch (error) {
      if (generation !== this.generation) return;
      if (this.state.status === 'denied') {
        failureCode(error);
        this.publish({ status: 'denied', session: null, error: 'logout_failed' });
        return;
      }
      const failure = secondFactorFailure(error);
      if (failure.retryable) this.challenge = challenge;
      this.publish({
        status: failure.retryable ? 'challenge' : 'anonymous',
        session: null,
        error: failure.code,
      });
    }
  };

  /** Go back to the password step; a verification answer that arrives later is ignored. */
  cancelSecondFactor = () => {
    if (this.state.status !== 'challenge') return;
    this.generation += 1;
    this.publish({ status: 'anonymous', session: null, error: null });
  };

  /** Keep the UI honest: a failed request does not prove server-side revocation. */
  signOut = async () => {
    const generation = ++this.generation;
    try {
      await this.withCookieLock(async () => {
        if (generation !== this.generation) return;
        await gatewayRequest('/v1/users/sessions/current', {
          ...cookieOptions,
          method: 'DELETE',
        });
        if (generation !== this.generation) return;
        this.markSession(null);
        this.publish({ status: 'anonymous', session: null, error: null });
      });
    } catch (error) {
      failureCode(error);
      if (generation === this.generation)
        this.publish({ ...this.state, error: 'logout_failed' });
    }
  };

  /** Refresh shortly before expiry; network failure never silently becomes an anonymous session. */
  async accessToken(): Promise<string> {
    if (localStorage.getItem(markerKey) !== this.observedMarker) {
      this.onStorage(new StorageEvent('storage', { key: markerKey }));
    }
    const session = this.state.session;
    if (this.state.status === 'unavailable') return this.requireAccessToken();
    if (!session || this.state.status !== 'authenticated')
      throw new ApiError(401, 'invalid_session');
    if (session.accessExpiresAt <= Date.now() + 30_000) await this.renew();
    return this.requireAccessToken();
  }

  requireAccessToken(): string {
    if (this.state.status === 'unavailable')
      throw new ApiError(503, this.state.error ?? 'request_failed');
    if (this.state.status !== 'authenticated' || !this.state.session) {
      throw new ApiError(401, 'invalid_session');
    }
    return this.state.session.accessToken;
  }

  invalidate() {
    this.generation += 1;
    this.publish({ status: 'anonymous', session: null, error: 'invalid_session' });
  }
}

function failureCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  if (error instanceof DOMException) return 'browser_unavailable';
  throw error;
}

/**
 * Classify a rejected second factor. Users answers `401 invalid_two_factor_code`
 * while the challenge still has attempts left, and `422` before it looks at the
 * challenge at all. A `429` without Users' `two_factor_attempts_exceeded` code is
 * the Gateway's per-address limit, which stops the request before Users counts it.
 * In those three cases the same challenge can take another code. Everything else
 * (expired or consumed challenge, attempts exhausted, unavailable service, lost
 * response) ends the step with the stable code the login screen explains.
 */
function secondFactorFailure(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof ApiError) {
    const rejectedCode = error.status === 401 && error.code === 'invalid_two_factor_code';
    if (rejectedCode || error.status === 422)
      return { code: 'invalid_two_factor_code', retryable: true };
    if (error.status === 429 && error.code !== 'two_factor_attempts_exceeded')
      return { code: 'rate_limited', retryable: true };
  }
  return { code: failureCode(error), retryable: false };
}

export const sessionStore = new SessionStore();
