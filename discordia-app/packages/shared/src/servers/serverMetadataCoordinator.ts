import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  ServerError,
  type ServerDetail,
  type ServersAdapter,
  type ServerSummary,
} from './servers';
import { type ServerSettings } from './settings';

export type MetadataObservation = Readonly<{
  data?: ServerSettings;
  requiredVersion?: string;
  stale: boolean;
  unavailable: boolean;
  error: string;
  canManage?: boolean;
}>;
type Scope = {
  users: number;
  target: bigint;
  queued: boolean;
  reading?: AbortController;
  followup: boolean;
  behindRetried: boolean;
  recovering: boolean;
  view: MetadataObservation;
};
const initial = (): MetadataObservation => ({
  data: undefined,
  canManage: undefined,
  stale: false,
  unavailable: false,
  error: '',
});
const identity = () => {
  const s = getActiveSession();
  return s ? `${s.identity.userId}/${s.identity.sessionId}` : '';
};

/**
 * One owner merges metadata for every visible consumer. It never supplies channel
 * authorization. Revision floors protect acknowledgements from older HTTP pages;
 * scope/session generations prevent a late read from restoring withdrawn data.
 * Socket timers reconnect only; reads follow observations or explicit lifecycle work.
 */
export class ServerMetadataCoordinator {
  private scopes = new Map<string, Scope>();
  private listeners = new Set<() => void>();
  private snapshot: Readonly<Record<string, MetadataObservation>> = {};
  private mounted = false;
  private active = true;
  private session = identity();
  private token = getActiveSession()?.accessToken;
  private unsubscribe?: () => void;
  private sockets: AbortController[] = [];
  private reconnect?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;
  private networkKey = '';
  private reads = 0;
  constructor(private adapter: ServersAdapter) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private emit() {
    this.snapshot = Object.fromEntries(
      [...this.scopes].map(([id, scope]) => [id, scope.view]),
    );
    this.listeners.forEach((listener) => listener());
  }
  mount() {
    this.mounted = true;
    this.unsubscribe = subscribeToSession(this.sessionChanged);
    this.sessionChanged();
    this.connect();
  }
  dispose() {
    this.mounted = false;
    this.unsubscribe?.();
    this.stop();
    for (const scope of this.scopes.values()) scope.reading?.abort();
  }
  private scope(id: string) {
    let scope = this.scopes.get(id);
    if (!scope) {
      scope = {
        users: 0,
        target: 0n,
        queued: false,
        followup: false,
        behindRetried: false,
        recovering: false,
        view: initial(),
      };
      this.scopes.set(id, scope);
    }
    return scope;
  }
  retain = (ids: readonly string[]) => {
    for (const id of new Set(ids)) this.scope(id).users++;
    this.connect();
    // Invitation recovery can queue while its server screen is unmounted.
    this.drain();
    return () => {
      for (const id of new Set(ids)) {
        const scope = this.scopes.get(id);
        if (scope && --scope.users === 0) {
          scope.reading?.abort();
          scope.queued = false;
        }
      }
      this.connect();
    };
  };
  /** Observing a full result clears absent image references; patch-merging would retain removed imagery. */
  observe = (value: ServerSummary | ServerDetail | ServerSettings) => {
    const id = 'serverId' in value ? value.serverId : value.id;
    const scope = this.scope(id);
    if (scope.view.unavailable) return;
    if (!value.settingsVersion) {
      this.disableSettings(scope);
      return;
    }
    const previous = scope.view.data;
    if (
      previous &&
      BigInt(value.settingsVersion) < BigInt(previous.settingsVersion)
    )
      return;
    const data =
      previous?.settingsVersion === value.settingsVersion
        ? previous
        : {
            serverId: id,
            name: value.name,
            iconUrl: value.iconUrl,
            bannerUrl: value.bannerUrl,
            settingsVersion: value.settingsVersion,
          };
    const canManage =
      'canManageServerSettings' in value
        ? value.canManageServerSettings === true
        : scope.view.canManage;
    if (
      previous &&
      previous === data &&
      canManage === scope.view.canManage &&
      !scope.view.stale &&
      !scope.view.error
    )
      return;
    scope.view = {
      data,
      canManage,
      requiredVersion: this.requiredVersion(scope, data),
      stale: BigInt(data.settingsVersion) < scope.target,
      unavailable: false,
      error: '',
    };
    this.emit();
    this.connect();
  };
  private disableSettings(scope: Scope) {
    scope.reading?.abort();
    scope.queued = false;
    scope.followup = false;
    scope.recovering = false;
    scope.target = 0n;
    scope.view = { ...initial(), canManage: false };
    this.emit();
    this.connect();
  }
  private requiredVersion(scope: Scope, data = scope.view.data) {
    const revision = BigInt(data?.settingsVersion ?? '0');
    const target = scope.target > revision ? scope.target : revision;
    return target > 0n ? target.toString() : undefined;
  }
  withdraw = (id: string) => {
    const scope = this.scope(id);
    scope.reading?.abort();
    scope.queued = false;
    scope.followup = false;
    scope.recovering = false;
    scope.view = {
      ...initial(),
      unavailable: true,
      error: 'Este servidor no está disponible.',
    };
    this.emit();
    this.connect();
  };
  retry = (id: string) => {
    const scope = this.scope(id);
    if (scope.view.unavailable) {
      scope.recovering = true;
    }
    scope.behindRetried = false;
    this.request(id);
    this.connect();
  };
  private sessionChanged = () => {
    const next = identity();
    const token = getActiveSession()?.accessToken;
    if (next !== this.session) {
      this.stop();
      this.session = next;
      for (const scope of this.scopes.values()) {
        scope.reading?.abort();
        scope.view = initial();
        scope.target = 0n;
        scope.queued = false;
        scope.followup = false;
        scope.recovering = false;
      }
      this.emit();
    }
    if (token !== this.token) {
      this.token = token;
      this.stop();
      this.connect();
    }
  };
  suspend = () => {
    this.active = false;
    this.stop();
    for (const scope of this.scopes.values()) {
      scope.reading?.abort();
      scope.queued = false;
    }
  };
  resume = () => {
    if (!this.active) {
      this.active = true;
      this.focus();
    }
  };
  focus = () => {
    for (const [id, scope] of this.scopes)
      if (scope.users && !scope.view.unavailable && scope.view.data)
        this.request(id);
    this.stop();
    this.connect();
  };
  private stop() {
    clearTimeout(this.reconnect);
    this.reconnect = undefined;
    this.sockets.forEach((socket) => socket.abort());
    this.sockets = [];
    this.networkKey = '';
  }
  private connect() {
    if (
      !this.mounted ||
      !this.active ||
      !this.session ||
      !this.adapter.settingsLive ||
      this.reconnect
    )
      return;
    const ids = [...this.scopes]
      .filter(([, s]) => s.users && s.view.data && !s.view.unavailable)
      .map(([id]) => id)
      .sort();
    const key = ids.join(',');
    if (key === this.networkKey) return;
    this.stop();
    this.networkKey = key;
    for (let offset = 0; offset < ids.length; offset += 500)
      this.partition(ids.slice(offset, offset + 500));
  }
  private partition(ids: string[]) {
    const controller = new AbortController();
    this.sockets.push(controller);
    const current = () => this.mounted && !controller.signal.aborted;
    try {
      this.adapter.settingsLive!.connect(
        ids,
        {
          ready: (id, version) => {
            if (current()) {
              this.reconnectAttempt = 0;
              this.notice(id, version, true);
            }
          },
          invalidated: (id, version) => {
            if (current()) this.notice(id, version);
          },
          unavailable: (id) => {
            if (current()) this.withdraw(id);
          },
          failed: (id) => {
            if (current()) this.failed(id ? [id] : ids);
          },
        },
        controller.signal,
      );
    } catch {
      if (current()) this.failed(ids);
    }
  }
  private notice(id: string, version: string, ready = false) {
    const scope = this.scopes.get(id);
    if (!scope?.users || scope.view.unavailable) return;
    const target = BigInt(version);
    if (!ready && target <= scope.target) return;
    if (
      ready &&
      target <= scope.target &&
      scope.reading &&
      !scope.reading.signal.aborted
    )
      return;
    if (target > scope.target) scope.target = target;
    if (
      scope.view.data &&
      scope.target <= BigInt(scope.view.data.settingsVersion)
    )
      return;
    scope.behindRetried = false;
    this.request(id);
  }
  private failed(ids: string[]) {
    for (const id of ids) {
      const scope = this.scopes.get(id);
      if (scope)
        scope.view = {
          ...scope.view,
          stale: true,
          error: 'No pudimos actualizar el servidor.',
        };
    }
    this.emit();
    this.stop();
    const delay = [1000, 2000, 4000, 30_000][
      Math.min(this.reconnectAttempt++, 3)
    ];
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      for (const [id, s] of this.scopes)
        if (s.users && !s.view.unavailable) this.request(id);
      this.connect();
    }, delay);
  }
  private request(id: string) {
    const scope = this.scope(id);
    if ((scope.view.unavailable && !scope.recovering) || !this.active) return;
    scope.view = {
      ...scope.view,
      requiredVersion: this.requiredVersion(scope),
      stale: true,
    };
    if (scope.reading && !scope.reading.signal.aborted) scope.followup = true;
    else scope.queued = true;
    this.emit();
    this.drain();
  }
  private drain() {
    if (!this.mounted || !this.active || !this.session) return;
    for (const [id, scope] of this.scopes) {
      if (this.reads >= 8) break;
      if (
        scope.users &&
        scope.queued &&
        !scope.reading &&
        (!scope.view.unavailable || scope.recovering)
      )
        void this.read(id, scope);
    }
  }
  /**
   * Native cancellation can leave a transport promise unsettled. Retire the read
   * on abort so it cannot block a resumed scope; the generation check still
   * rejects late transport results and the transport receives the same signal.
   */
  private async read(id: string, scope: Scope) {
    const controller = new AbortController();
    const session = this.session;
    scope.queued = false;
    scope.reading = controller;
    scope.followup = false;
    this.reads++;
    const timer = setTimeout(() => controller.abort(), 15_000);
    let retire = () => {};
    const retired = new Promise<never>((_, reject) => {
      retire = () => reject(new Error('Metadata read retired'));
      controller.signal.addEventListener('abort', retire, { once: true });
    });
    const current = () =>
      this.mounted &&
      session === this.session &&
      !controller.signal.aborted &&
      scope.users > 0;
    try {
      const value = await Promise.race([
        this.adapter.open(id, controller.signal),
        retired,
      ]);
      if (value.id !== id) throw new Error('Mismatched server detail');
      if (current()) this.readResult(scope, value);
    } catch (error) {
      if (current()) {
        if (error instanceof ServerError && error.accessDenied)
          this.withdraw(id);
        else {
          scope.recovering = false;
          scope.view = {
            ...scope.view,
            stale: true,
            error: 'No pudimos actualizar el servidor.',
          };
          this.emit();
        }
      }
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', retire);
      this.reads--;
      if (scope.reading === controller) {
        scope.reading = undefined;
        if (scope.followup && current()) scope.queued = true;
      }
      this.drain();
    }
  }
  private readResult(scope: Scope, value: ServerDetail) {
    if (scope.recovering) {
      scope.recovering = false;
      scope.view = initial();
    }
    this.observe(value);
    if (!value.settingsVersion) return;
    const behind = BigInt(value.settingsVersion) < scope.target;
    scope.view = {
      ...scope.view,
      stale: behind,
      error: behind ? 'La actualización sigue pendiente.' : '',
    };
    if (behind && !scope.behindRetried) {
      scope.behindRetried = true;
      scope.followup = true;
    }
    this.emit();
  }
}
