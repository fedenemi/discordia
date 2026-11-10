import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  isPresenceId,
  type PresenceAdapter,
  type PresenceCommand,
  type PresenceConnection,
  type PresenceFrame,
  type PresenceStatus,
} from './protocol';

type Observation = {
  id: string;
  users: string[];
  sequence: bigint;
  baseline: boolean;
};
export type PresenceSnapshot = Readonly<{
  connection: 'connecting' | 'connected' | 'unavailable' | 'suspended';
  statuses: ReadonlyMap<string, PresenceStatus>;
  limited: boolean;
  idleTimeoutSeconds?: number;
}>;

/** One logical login owns leases and observations, independent of routes.
 * Only Communications computes effective presence. Unknown observations are absent
 * from the map, never converted to offline. Each socket attempt fences callbacks,
 * and synchronous login retirement prevents old credentials leaking into new UI.
 */
export class PresenceSession {
  private identity = getActiveSession()?.identity;
  private controller?: AbortController;
  private connection?: PresenceConnection;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private unsubscribeSession?: () => void;
  private retryDelay = 1000;
  private retired = false;
  private suspended = false;
  private foreground = true;
  private interacted = true;
  private ready = false;
  private watches = new Map<symbol, string[]>();
  private observations = new Map<string, Observation>();
  private listeners = new Set<() => void>();
  private snapshot: PresenceSnapshot = {
    connection: 'unavailable',
    statuses: new Map(),
    limited: false,
  };

  constructor(
    private adapter: PresenceAdapter,
    private createId: () => string = () => globalThis.crypto.randomUUID(),
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private current() {
    const next = getActiveSession()?.identity;
    return (
      !this.retired &&
      !!this.identity &&
      next?.userId === this.identity.userId &&
      next?.sessionId === this.identity.sessionId
    );
  }
  private update(patch: Partial<PresenceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  mount = () => {
    this.retired = false;
    this.suspended = false;
    this.unsubscribeSession = subscribeToSession(() => {
      if (!this.current()) this.dispose();
    });
  };

  /** Events only mark a dirty bit; periodic heartbeats never manufacture activity. */
  recordActivity = () => {
    if (this.current() && this.foreground && !this.suspended)
      this.interacted = true;
  };
  setForeground = (value: boolean) => {
    const changed = this.foreground !== value;
    this.foreground = value;
    if (!value) this.interacted = false;
    else if (changed) this.recordActivity();
  };

  start = () => {
    if (!this.current() || this.suspended) return;
    this.closeAttempt();
    const controller = new AbortController();
    this.controller = controller;
    this.update({ connection: 'connecting', statuses: new Map() });
    const valid = () =>
      this.current() &&
      !controller.signal.aborted &&
      this.controller === controller;
    this.deadline = setTimeout(() => {
      if (valid()) this.failed();
    }, 10_000);
    try {
      this.connection = this.adapter.connect(
        {
          frame: (frame) => {
            if (valid()) this.receive(frame);
          },
          closed: () => {
            if (valid()) this.failed();
          },
        },
        controller.signal,
      );
    } catch {
      this.failed();
    }
  };
  private closeAttempt() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    clearTimeout(this.retry);
    this.controller?.abort();
    this.connection?.close();
    this.connection = undefined;
    this.ready = false;
    this.observations.clear();
  }
  private failed() {
    this.closeAttempt();
    this.update({ connection: 'unavailable', statuses: new Map() });
    if (!this.current() || this.suspended) return;
    this.retry = setTimeout(this.start, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
  }
  private send(command: PresenceCommand) {
    try {
      if (!this.connection) throw new Error('No presence connection');
      this.connection.send(command);
      return true;
    } catch {
      this.failed();
      return false;
    }
  }
  private heartbeat = () => {
    if (!this.ready || !this.current()) return;
    const active = this.foreground && this.interacted;
    this.interacted = false;
    this.deadline = setTimeout(() => this.failed(), 10_000);
    this.send({ type: 'presence.heartbeat.v1', active });
  };
  private receive(frame: PresenceFrame) {
    if (frame.type === 'connected') {
      if (this.ready) return;
      this.ready = true;
      clearTimeout(this.deadline);
      this.heartbeat();
      this.reconcileWatches();
    } else if (frame.type === 'presence.heartbeat_ack.v1') {
      if (!this.ready) return this.failed();
      clearTimeout(this.deadline);
      clearTimeout(this.timer);
      this.retryDelay = 1000;
      this.update({
        connection: 'connected',
        idleTimeoutSeconds: frame.idle_timeout_seconds,
      });
      this.timer = setTimeout(
        this.heartbeat,
        frame.heartbeat_interval_seconds * 1000,
      );
    } else if (frame.type === 'presence.error.v1') {
      // Errors have no command correlation; retire the whole attempt before retry.
      this.failed();
    } else if ('sequence' in frame) this.receiveObservation(frame);
  }

  private receiveObservation(
    frame: Extract<PresenceFrame, { sequence: string }>,
  ) {
    const observation = this.observations.get(frame.subscription_id);
    if (!observation) return;
    const sequence = BigInt(frame.sequence);
    if (sequence <= observation.sequence) return;
    if (frame.statuses.some((row) => !observation.users.includes(row.user_id)))
      return this.failed();
    const gap = sequence !== observation.sequence + 1n;
    observation.sequence = sequence;
    const statuses = new Map(this.snapshot.statuses);
    if (
      frame.type === 'presence.unavailable.v1' ||
      (gap && frame.type === 'presence.changed.v1')
    ) {
      observation.baseline = false;
      observation.users.forEach((id) => statuses.delete(id));
      this.update({ statuses });
      if (gap && frame.type === 'presence.changed.v1')
        this.subscribeObservation(observation);
      return;
    }
    if (frame.type === 'presence.snapshot.v1') {
      observation.baseline = true;
      observation.users.forEach((id) => statuses.set(id, 'offline'));
    }
    if (!observation.baseline) return;
    frame.statuses.forEach((row) => statuses.set(row.user_id, row.status));
    this.update({ statuses });
  }

  /** Consumers retain only represented UUIDs. Overlapping views share batches.
   * The protocol bounds one socket to 500 users; excess IDs stay unknown and
   * `limited` lets a future list restrict its observation to the visible window.
   */
  observe = (ids: readonly string[]) => {
    if (ids.some((id) => !isPresenceId(id)))
      throw new Error('Invalid presence user ID');
    const key = Symbol();
    this.watches.set(key, [...new Set(ids.map((id) => id.toLowerCase()))]);
    this.reconcileWatches();
    return () => {
      this.watches.delete(key);
      this.reconcileWatches();
    };
  };
  private subscribeObservation(observation: Observation) {
    return this.send({
      type: 'presence.subscribe.v1',
      subscription_id: observation.id,
      user_ids: observation.users,
    });
  }
  private reconcileWatches() {
    const all = [...new Set([...this.watches.values()].flat())].sort();
    const wanted = all.slice(0, 500);
    const statuses = new Map(
      [...this.snapshot.statuses].filter(([id]) => wanted.includes(id)),
    );
    this.update({ limited: all.length > 500, statuses });
    if (!this.ready || !this.current()) return;
    const batches: string[][] = [];
    for (let i = 0; i < wanted.length; i += 50)
      batches.push(wanted.slice(i, i + 50));
    for (const [key, observation] of this.observations) {
      if (batches.some((batch) => batch.join() === observation.users.join()))
        continue;
      this.observations.delete(key);
      observation.users.forEach((id) => statuses.delete(id));
      if (!this.send({ type: 'presence.unsubscribe.v1', subscription_id: key }))
        return;
    }
    this.update({ statuses: new Map(statuses) });
    for (const users of batches) {
      if (
        [...this.observations.values()].some(
          (row) => row.users.join() === users.join(),
        )
      )
        continue;
      const observation = {
        id: this.createId(),
        users,
        sequence: 0n,
        baseline: false,
      };
      this.observations.set(observation.id, observation);
      if (!this.subscribeObservation(observation)) return;
    }
  }
  suspend = () => {
    this.suspended = true;
    this.interacted = false;
    this.closeAttempt();
    this.update({ connection: 'suspended', statuses: new Map() });
  };
  resume = () => {
    if (!this.suspended) return;
    this.suspended = false;
    this.interacted = this.foreground;
    this.start();
  };
  dispose = () => {
    this.retired = true;
    this.unsubscribeSession?.();
    this.closeAttempt();
    this.watches.clear();
    this.update({
      connection: 'unavailable',
      statuses: new Map(),
      limited: false,
      idleTimeoutSeconds: undefined,
    });
  };
}
