import { useCallback, useEffect, useMemo, useState } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';
import {
  ServerError,
  serverErrorMessage,
  type ServerDetail,
  type ServersAdapter,
} from './servers';
import type {
  NavigationLiveAdapter,
  NavigationUnavailableReason,
} from './navigationLive';
import {
  isServerRetired,
  retireServer,
  serverSessionKey,
  subscribeToServerRetirement,
} from './serverRetirement';
import {
  mergeServerMetadata,
  useServerMetadataScopes,
  useServerMetadataSession,
} from './serverMetadataSession';

export type NavigationLiveOptions = Readonly<{
  liveAdapter?: NavigationLiveAdapter;
  active?: boolean;
}>;
type View = Readonly<{
  data?: ServerDetail;
  loading: boolean;
  error: string;
  stale: boolean;
  accessDenied: boolean;
  unavailableReason?: NavigationUnavailableReason;
}>;
const initial: View = {
  loading: true,
  error: '',
  stale: false,
  accessDenied: false,
};
type Observation = { owner?: NavigationOwner; view: View };

/** Own current navigation reads and an independent, membership-authorized watch. */
export function useServerNavigation(
  id: string,
  adapter: ServersAdapter,
  options: NavigationLiveOptions = {},
) {
  useServerMetadataScopes([id]);
  const { coordinator, observations } = useServerMetadataSession();
  const [observation, setObservation] = useState<Observation>({
    view: initial,
  });
  const live = options.liveAdapter ?? adapter.navigationLive;
  const owner = useMemo(() => {
    const next = new NavigationOwner(id, adapter, live, (view) =>
      setObservation({ owner: next, view }),
    );
    return next;
  }, [id, adapter, live]);
  useEffect(() => {
    owner.mount();
    return () => owner.dispose();
  }, [owner]);
  useEffect(
    () => owner.setActive(options.active !== false),
    [owner, options.active],
  );
  const view = observation.owner === owner ? observation.view : initial;
  useNavigationCues(id, owner, view.data?.muteExpiresAt);
  useEffect(() => {
    if (view.data) coordinator?.observe(view.data);
  }, [coordinator, view.data]);
  const metadata = observations[id];
  const data = view.data && mergeServerMetadata(view.data, metadata);
  return {
    ...view,
    data: metadata?.unavailable ? undefined : data,
    stale: view.stale || metadata?.stale === true,
    error: metadata?.unavailable ? metadata.error : view.error,
    retry: useCallback(() => {
      coordinator?.retry(id);
      owner.retry();
    }, [coordinator, id, owner]),
  };
}

/** `setTimeout` keeps its delay in a signed 32-bit integer. */
const MAX_TIMER_MS = 2_147_483_647;
/** Re-read slightly late, so Servers' clock has passed the deadline too. */
const MUTE_EXPIRY_MARGIN_MS = 1_000;

/** Everything that makes this viewer re-read its own navigation. */
function useNavigationCues(
  id: string,
  owner: NavigationOwner,
  muteExpiresAt: string | undefined,
) {
  // The channel tree is filtered per viewer by Servers, so its live event names
  // no channel: each client re-reads its own authorized tree once per event.
  useLiveEvent('server.navigation.changed', (dispatch) => {
    if (dispatch.serverId === id) owner.refresh();
  });
  useLiveResync((resync) => {
    if (!resync.serverId || resync.serverId === id) owner.refresh();
  });
  // A mute changes what this member may write without moving any navigation
  // revision, so the member's own mute event is the cue. Another member's mute
  // changes nothing this viewer reads.
  useLiveEvent('server.member.mute_updated', (dispatch) => {
    const own = getActiveSession()?.identity.userId;
    if (own && dispatch.serverId === id && dispatch.data.user_id === own)
      owner.refresh();
  });
  // The deadline is known in advance, so the composer comes back when the mute
  // ends even if that event is missed. The effect is keyed by the deadline: a
  // re-read that still reports the same one (clock skew) schedules nothing new.
  useEffect(() => {
    if (!muteExpiresAt) return undefined;
    const delay =
      Date.parse(muteExpiresAt) - Date.now() + MUTE_EXPIRY_MARGIN_MS;
    if (delay > MAX_TIMER_MS) return undefined;
    const timer = setTimeout(() => owner.refresh(), Math.max(delay, 0));
    return () => clearTimeout(timer);
  }, [muteExpiresAt, owner]);
}

/**
 * Changes during a read set one dirty flag, so overlapping results cannot restore
 * withdrawn channels. Socket readiness always requests a post-admission baseline.
 * Reconnect timers open sockets only: there is no periodic navigation HTTP read.
 */
class NavigationOwner {
  private view: View = initial;
  private disposed = true;
  private active = true;
  private reading = false;
  private dirty = false;
  private generation = 0;
  private revision = 0n;
  private reconnectAttempt = 0;
  private streamFailed = false;
  private connection?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private unsubscribe?: () => void;
  private unsubscribeRetirement?: () => void;
  private identity = this.sessionIdentity();
  private token = getActiveSession()?.accessToken;
  constructor(
    private id: string,
    private adapter: ServersAdapter,
    private live: NavigationLiveAdapter | undefined,
    private publish: (view: View) => void,
  ) {}

  private sessionIdentity() {
    return serverSessionKey() ?? '';
  }
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    if (!this.disposed) this.publish(this.view);
  }
  mount() {
    this.disposed = false;
    this.publish(this.view);
    this.unsubscribe = subscribeToSession(this.sessionChanged);
    this.unsubscribeRetirement = subscribeToServerRetirement(
      this.retirementChanged,
    );
    this.retirementChanged();
    this.request();
  }
  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.reading = false;
    this.dirty = false;
    this.stopConnection();
    this.unsubscribe?.();
    this.unsubscribeRetirement?.();
  }
  private retirementChanged = () => {
    if (isServerRetired(this.id)) this.withdraw('server_deleted');
  };
  private stopConnection() {
    clearTimeout(this.timer);
    this.connection?.abort();
    this.connection = undefined;
  }
  private sessionChanged = () => {
    const identity = this.sessionIdentity();
    const token = getActiveSession()?.accessToken;
    const replaced = identity !== this.identity;
    if (replaced) {
      this.identity = identity;
      this.generation += 1;
      this.reading = false;
      this.dirty = false;
      this.streamFailed = false;
      this.update({ ...initial, data: undefined });
      this.retirementChanged();
      if (identity) this.request();
    }
    if (replaced || token !== this.token) {
      this.token = token;
      this.stopConnection();
      this.connect();
    }
  };
  setActive(active: boolean) {
    const returning = !this.active && active;
    this.active = active;
    if (active) {
      if (returning) this.request();
      this.connect();
    } else {
      this.stopConnection();
    }
  }
  /** Re-read after a live event; overlapping events coalesce into one read. */
  refresh() {
    if (this.disposed || !this.view.data) return;
    this.update({ stale: true });
    this.request();
  }
  retry = () => {
    this.request();
    this.stopConnection();
    this.reconnectAttempt = 0;
    this.connect();
  };
  private connect() {
    if (
      this.disposed ||
      !this.active ||
      !this.live ||
      this.connection ||
      !getActiveSession() ||
      isServerRetired(this.id)
    )
      return;
    const controller = new AbortController();
    this.connection = controller;
    this.revision = 0n;
    const current = () =>
      !this.disposed &&
      this.connection === controller &&
      !controller.signal.aborted;
    try {
      this.live.connect(
        this.id,
        {
          ready: (revision) => {
            if (!current() || BigInt(revision) <= this.revision) return;
            this.revision = BigInt(revision);
            this.reconnectAttempt = 0;
            this.streamFailed = false;
            this.request();
          },
          invalidated: (revision) => {
            if (!current() || BigInt(revision) <= this.revision) return;
            this.revision = BigInt(revision);
            this.update({ stale: true });
            this.request();
          },
          failed: (denied, reason) => {
            if (current()) this.connectionFailed(denied, reason);
          },
        },
        controller.signal,
      );
    } catch {
      if (current()) this.connectionFailed(false);
    }
  }
  private connectionFailed(
    denied: boolean,
    reason?: NavigationUnavailableReason,
  ) {
    this.stopConnection();
    this.streamFailed = true;
    if (denied) {
      if (reason === 'server_deleted')
        retireServer(this.id, this.identity || null);
      this.withdraw(reason);
      return;
    }
    this.update({
      stale: true,
      error: 'No pudimos actualizar los canales. Intentá nuevamente.',
    });
    const delay = [1000, 2000, 4000, 30_000][
      Math.min(this.reconnectAttempt++, 3)
    ];
    this.timer = setTimeout(() => this.connect(), delay);
  }
  /** Withdraw access without inventing purge evidence. Only the explicit
   * deletion reason establishes a login-wide fence against later reads.
   */
  private withdraw(reason?: NavigationUnavailableReason) {
    this.generation += 1;
    this.reading = false;
    this.dirty = false;
    this.stopConnection();
    this.update({
      data: undefined,
      loading: false,
      stale: true,
      accessDenied: true,
      unavailableReason: reason,
      error: 'Este servidor no está disponible.',
    });
  }
  private request() {
    if (this.disposed || isServerRetired(this.id)) return;
    this.dirty = true;
    if (!this.reading) void this.read();
  }
  private async read() {
    this.reading = true;
    const generation = this.generation;
    while (this.dirty && !this.disposed && generation === this.generation) {
      this.dirty = false;
      this.update({
        loading: !this.view.data,
        ...(!this.streamFailed ? { error: '' } : {}),
      });
      try {
        const data = await this.adapter.open(this.id);
        if (this.disposed || generation !== this.generation) return;
        this.update({
          data,
          accessDenied: false,
          unavailableReason: undefined,
          loading: false,
          stale: this.dirty || this.streamFailed,
          ...(!this.streamFailed ? { error: '' } : {}),
        });
      } catch (failure) {
        if (this.disposed || generation !== this.generation) return;
        const denied = failure instanceof ServerError && failure.accessDenied;
        this.update({
          ...(denied ? { data: undefined } : {}),
          ...(denied
            ? { accessDenied: true, unavailableReason: undefined }
            : {}),
          loading: false,
          stale: true,
          error: serverErrorMessage(failure),
        });
        if (denied) {
          this.stopConnection();
          this.dirty = false;
        }
      }
    }
    if (generation === this.generation) this.reading = false;
  }
}
