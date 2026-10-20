import { useCallback, useEffect, useMemo, useState } from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  ServerError,
  serverErrorMessage,
  type ServerDetail,
  type ServersAdapter,
} from './servers';
import type { NavigationLiveAdapter } from './navigationLive';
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
}>;
const initial: View = { loading: true, error: '', stale: false };

/** Own current navigation reads and an independent, membership-authorized watch. */
export function useServerNavigation(
  id: string,
  adapter: ServersAdapter,
  options: NavigationLiveOptions = {},
) {
  useServerMetadataScopes([id]);
  const { coordinator, observations } = useServerMetadataSession();
  const [observation, setObservation] = useState<{
    owner?: NavigationOwner;
    view: View;
  }>({ view: initial });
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
  useEffect(() => {
    if (view.data) coordinator?.observe(view.data);
  }, [coordinator, view.data]);
  const metadata = observations[id];
  return {
    ...view,
    data: metadata?.unavailable
      ? undefined
      : view.data
        ? mergeServerMetadata(view.data, coordinator)
        : undefined,
    stale: view.stale || metadata?.stale === true,
    error: metadata?.unavailable ? metadata.error : view.error,
    retry: useCallback(() => {
      coordinator?.retry(id);
      owner.retry();
    }, [coordinator, id, owner]),
  };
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
  private identity = this.sessionIdentity();
  private token = getActiveSession()?.accessToken;
  constructor(
    private id: string,
    private adapter: ServersAdapter,
    private live: NavigationLiveAdapter | undefined,
    private publish: (view: View) => void,
  ) {}

  private sessionIdentity() {
    const session = getActiveSession();
    return session
      ? `${session.identity.userId}/${session.identity.sessionId}`
      : '';
  }
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    if (!this.disposed) this.publish(this.view);
  }
  mount() {
    this.disposed = false;
    this.publish(this.view);
    this.unsubscribe = subscribeToSession(this.sessionChanged);
    this.request();
  }
  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.reading = false;
    this.dirty = false;
    this.stopConnection();
    this.unsubscribe?.();
  }
  private stopConnection() {
    clearTimeout(this.timer);
    this.connection?.abort();
    this.connection = undefined;
  }
  private sessionChanged = () => {
    const identity = this.sessionIdentity();
    const token = getActiveSession()?.accessToken;
    if (identity !== this.identity) {
      this.identity = identity;
      this.generation += 1;
      this.reading = false;
      this.dirty = false;
      this.streamFailed = false;
      this.update({ ...initial, data: undefined });
      if (identity) this.request();
    }
    if (token !== this.token) {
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
      !getActiveSession()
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
          failed: (denied) => {
            if (current()) this.connectionFailed(denied);
          },
        },
        controller.signal,
      );
    } catch {
      if (current()) this.connectionFailed(false);
    }
  }
  private connectionFailed(denied: boolean) {
    this.stopConnection();
    this.streamFailed = true;
    if (denied) {
      this.generation += 1;
      this.reading = false;
      this.dirty = false;
      this.update({
        data: undefined,
        loading: false,
        stale: true,
        error: 'Este servidor no está disponible.',
      });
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
  private request() {
    if (this.disposed) return;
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
          loading: false,
          stale: this.dirty || this.streamFailed,
          ...(!this.streamFailed ? { error: '' } : {}),
        });
      } catch (failure) {
        if (this.disposed || generation !== this.generation) return;
        const denied = failure instanceof ServerError && failure.accessDenied;
        this.update({
          ...(denied ? { data: undefined } : {}),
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
