import { getActiveSession } from '../auth/activeSession';
import { PublicProfileError, type PublicProfileAdapter } from './publicProfile';
import {
  emptyPublicProfile,
  type PublicProfileState,
} from './publicProfileView';

/** A primitive store snapshot detects identity replacement even on a reused object. */
export function publicProfileLoginKey(): string {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}/${identity.sessionId}` : '';
}

/** One dialog/login/target owns one finite page and cancellation scope. There is
 * no persistence or polling. Every completion rechecks the immutable login, so
 * logout/replacement discards results even before React's cleanup is scheduled. */
export class PublicProfileController {
  private state: PublicProfileState;
  private listeners = new Set<() => void>();
  private request?: AbortController;
  private cursor: string | null = null;
  private pagePending = false;
  constructor(
    private adapter: PublicProfileAdapter,
    private target: string | null,
    private login: string,
    private active: boolean,
  ) {
    this.state = emptyPublicProfile(this.enabled() ? 'loading' : 'closed');
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private enabled() {
    return Boolean(
      this.target &&
      this.login &&
      this.active &&
      this.login === publicProfileLoginKey(),
    );
  }
  private current(request: AbortController) {
    return (
      this.enabled() && this.request === request && !request.signal.aborted
    );
  }
  private publish(value: PublicProfileState) {
    this.state = value;
    this.listeners.forEach((listener) => listener());
  }
  retire = () => {
    this.request?.abort();
    this.request = undefined;
    this.pagePending = false;
  };
  refresh = () => {
    this.retire();
    this.cursor = null;
    this.publish(emptyPublicProfile(this.enabled() ? 'loading' : 'closed'));
    if (!this.enabled()) return;
    const request = new AbortController();
    this.request = request;
    void this.loadProfile(request);
  };
  private async loadProfile(request: AbortController) {
    try {
      const profile = await this.adapter.readProfile(
        this.target!,
        request.signal,
      );
      if (!this.current(request)) return;
      if (profile.userId !== this.target)
        throw new PublicProfileError('unexpected_response');
      this.publish({
        ...emptyPublicProfile('ready'),
        profile,
        serversLoading: true,
      });
      void this.loadCustomStatus(request);
      await this.loadServers(null, request);
    } catch (error) {
      if (!this.current(request)) return;
      this.publish(
        emptyPublicProfile(
          error instanceof PublicProfileError && error.code === 'not_found'
            ? 'unavailable'
            : 'error',
        ),
      );
    }
  }
  /** Optional metadata never delays the profile or the common-server list.
   * Use the same target/login scope so an old status cannot reach a new card. */
  private async loadCustomStatus(request: AbortController) {
    try {
      const value = await this.adapter.readCustomStatus?.(
        this.target!,
        request.signal,
      );
      if (value?.trim() && this.current(request))
        this.publish({ ...this.state, customStatus: value });
    } catch {
      // A failed summary is not a failed public profile. The next live refresh
      // or opening will fetch current metadata without retrying in a loop.
    }
  }
  retryServers = () => {
    if (this.request) void this.loadServers(null, this.request);
  };
  loadMore = () => {
    if (this.request && this.state.hasMore)
      void this.loadServers(this.cursor, this.request);
  };
  private async loadServers(cursor: string | null, request: AbortController) {
    if (
      !this.current(request) ||
      this.pagePending ||
      this.state.status !== 'ready'
    )
      return;
    this.pagePending = true;
    this.publish({ ...this.state, serversLoading: true, serversError: null });
    try {
      const page = await this.adapter.readMutualServers(
        this.target!,
        cursor,
        request.signal,
      );
      if (!this.current(request)) return;
      if (page.nextCursor && page.nextCursor === cursor)
        throw new PublicProfileError('unexpected_response');
      this.cursor = page.nextCursor;
      const servers =
        cursor && !page.servers.length ? this.state.servers : page.servers;
      this.publish({
        ...this.state,
        servers,
        hasMore: Boolean(page.nextCursor),
        serversLoading: false,
      });
    } catch (error) {
      if (!this.current(request)) return;
      const code =
        error instanceof PublicProfileError ? error.code : 'unavailable';
      this.cursor = null;
      this.publish({
        ...this.state,
        servers: [],
        hasMore: false,
        serversLoading: false,
        serversError: code,
      });
    } finally {
      if (this.request === request) this.pagePending = false;
    }
  }
}
