import { vi } from 'vitest';
import { act } from '@testing-library/react';
import { getActiveSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import type {
  UnreadLiveAdapter,
  UnreadLiveControl,
  UnreadLiveListener,
  UnreadLiveConnection,
} from './unreadLive';

export const serverId = '10000000-0000-4000-8000-000000000001';
export const otherServerId = '10000000-0000-4000-8000-000000000002';
export const channelId = '11000000-0000-4000-8000-000000000001';
export const subscriptionId = '30000000-0000-4000-8000-000000000001';
export const publisherEpoch = '40000000-0000-4000-8000-000000000002';
function attemptSubscription(index: number) {
  return `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
}
export const session: AuthenticatedSession = {
  accessToken: 'dis-271-test-token',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '12000000-0000-4000-8000-000000000001',
    sessionId: '13000000-0000-4000-8000-000000000001',
    isStaff: false,
  },
};

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function snapshot(id = serverId, unread = false) {
  return {
    serverId: id,
    hasUnread: unread,
    unreadChannelIds: unread ? [channelId] : [],
  };
}

/** Separately controlled HTTP completions; source health never resolves these gates. */
export function restartSnapshotGates(ids = [serverId, otherServerId]) {
  return new Map(
    ids.map((id) => [
      id,
      {
        outage: deferred<ServerUnreadSnapshot>(),
        cover: deferred<ServerUnreadSnapshot>(),
        late: deferred<ServerUnreadSnapshot>(),
        final: deferred<ServerUnreadSnapshot>(),
      },
    ]),
  );
}

/** Restart HTTP fixture: baseline, outage 502, early covering 502, then independently
 * controlled late coverage and final barrier. Unexpected extra reads still count
 * and fail, rather than manufacturing successful results or extending a retry loop.
 */
export function restartReadRace() {
  const gates = restartSnapshotGates();
  const ids = [...gates.keys()];
  const stages = ['outage', 'cover', 'late', 'final'] as const;
  const counts = new Map<string, number>();
  const readServer = vi.fn<UnreadAdapter['readServer']>((id) => {
    const count = (counts.get(id) ?? 0) + 1;
    counts.set(id, count);
    if (count === 1) return Promise.resolve(snapshot(id));
    const stage = stages[count - 2];
    return stage
      ? gates.get(id)![stage].promise
      : Promise.reject(new UnreadError('unexpected_response'));
  });
  function finish(stage: (typeof stages)[number], usable = false) {
    gates.forEach((gate, id) => {
      if (usable) gate[stage].resolve(snapshot(id, true));
      // The Gateway adapter maps HTTP 502 to this error code.
      else gate[stage].reject(new UnreadError('unexpected_response'));
    });
  }
  return {
    ids,
    readServer,
    readsFor: (id: string) => counts.get(id) ?? 0,
    finish,
  };
}

/** A fixed 32-second fake idle window, with fresh checkpoints every two seconds.
 * HTTP availability is controlled separately; these checkpoints only observe source health.
 */
export async function healthyCheckpointWindow(
  lastCheckpoint: number,
  deliver: (sequence: string) => Promise<void>,
) {
  for (let offset = 1; offset <= 16; offset += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await deliver(String(lastCheckpoint + offset));
  }
}

/** Controlled external adapter, with late callbacks retained to exercise fencing. */
export function liveHarness() {
  const attempts: Array<{
    listener: UnreadLiveListener;
    signal: AbortSignal;
    connection: ReturnType<UnreadLiveAdapter['connect']>;
    accessToken?: string;
  }> = [];
  const adapter: UnreadLiveAdapter = {
    connect: vi.fn((listener, signal) => {
      const connection = {
        setScopes: vi.fn(),
        ack: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(),
      };
      attempts.push({
        listener,
        signal,
        connection,
        accessToken: getActiveSession()?.accessToken,
      });
      return connection;
    }),
  };
  function emit(control: UnreadLiveControl, index = attempts.length - 1) {
    attempts[index].listener.onControl(control);
  }
  function ready(index = attempts.length - 1) {
    const attempt = attempts[index];
    const calls = vi.mocked(attempt.connection.setScopes).mock.calls;
    const [server_ids, generation] = calls[calls.length - 1];
    emit(
      {
        type: 'notification.ready.v1',
        request_id: '20000000-0000-4000-8000-000000000001',
        subscription_id: attemptSubscription(index),
        generation,
        server_ids,
      },
      index,
    );
  }
  function invalidate(seq: string, id = serverId, index = attempts.length - 1) {
    emit(
      {
        type: 'notification.invalidate.v1',
        subscription_id: attemptSubscription(index),
        server_id: id,
        delivery_seq: seq,
      },
      index,
    );
  }
  function heartbeat(
    heartbeat_seq = '1',
    delivery_seq = '0',
    healthy = true,
    epoch = publisherEpoch,
  ) {
    emit({
      type: 'notification.heartbeat.v1',
      subscription_id: attemptSubscription(attempts.length - 1),
      publisher_epoch: epoch,
      heartbeat_seq,
      delivery_seq,
      healthy,
    });
  }
  function recover(
    seq: string,
    reason:
      | 'source_gap'
      | 'publisher_stale'
      | 'overflow'
      | 'queue_reset'
      | 'provider_unavailable' = 'overflow',
  ) {
    emit({
      type: 'notification.recovery_required.v1',
      subscription_id: attemptSubscription(attempts.length - 1),
      all: true,
      reason,
      delivery_seq: seq,
    });
  }
  return { adapter, attempts, emit, ready, invalidate, heartbeat, recover };
}

/** Mirrors Communications' resync response, with a finite socket-like microtask queue.
 * Every request advances delivery even when its target is unchanged. Stop emitting
 * after four responses so a feedback defect produces measurable calls, never a hang.
 */
export function finiteResyncResponder(
  connection: Pick<UnreadLiveConnection, 'resync'>,
  deliver: (control: UnreadLiveControl) => void,
  lastDelivery = '0',
) {
  let sequence = BigInt(lastDelivery);
  const responses: UnreadLiveControl[] = [];
  vi.mocked(connection.resync).mockImplementation((target) => {
    if (responses.length >= 4) return;
    sequence += 1n;
    const control: UnreadLiveControl = {
      type: 'notification.recovery_required.v1',
      subscription_id: target.subscription_id,
      ...('all' in target
        ? { all: true as const }
        : { server_ids: [...target.server_ids] }),
      reason: 'source_gap',
      delivery_seq: String(sequence),
    };
    responses.push(control);
    void Promise.resolve().then(() => deliver(control));
  });
  return responses;
}

export class TestSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: TestSocket[] = [];
  readyState = TestSocket.CONNECTING;
  sent: string[] = [];
  close = vi.fn(() => {
    this.readyState = TestSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  });
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols?: string | string[] | null,
    readonly options?: { headers: Record<string, string> },
  ) {
    TestSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  open() {
    this.readyState = TestSocket.OPEN;
    this.onopen?.(new Event('open'));
  }
  emit(value: unknown) {
    this.raw(JSON.stringify(value));
  }
  raw(data: string) {
    this.onmessage?.({ data } as MessageEvent);
  }
  commands(type: string) {
    return this.sent
      .map((data) => JSON.parse(data) as Record<string, unknown>)
      .filter((frame) => frame.type === type);
  }
}

/** Exercise the real parser/transport while using the same finite backend response. */
export function finiteSocketResyncResponder(
  socket: TestSocket,
  lastDelivery = '0',
) {
  const connection = { resync: vi.fn<UnreadLiveConnection['resync']>() };
  const responses = finiteResyncResponder(
    connection,
    (control) => socket.emit(control),
    lastDelivery,
  );
  const send = socket.send.bind(socket);
  vi.spyOn(socket, 'send').mockImplementation((data) => {
    send(data);
    const command = JSON.parse(data) as Parameters<
      UnreadLiveConnection['resync']
    >[0] & { type: string };
    if (command.type === 'notification.resync.v1') connection.resync(command);
  });
  return responses;
}

export function readySocket(socket: TestSocket, subscription = subscriptionId) {
  socket.open();
  socket.emit({ type: 'connected' });
  const command = socket.commands('notification.subscribe.v1').at(-1)!;
  socket.emit({
    type: 'notification.ready.v1',
    request_id: command.request_id,
    subscription_id: subscription,
    generation: command.generation,
    server_ids: command.server_ids,
  });
}

export function heartbeatSocket(
  socket: TestSocket,
  heartbeatSeq: string,
  deliverySeq = '0',
  subscription = subscriptionId,
) {
  socket.emit({
    type: 'notification.heartbeat.v1',
    subscription_id: subscription,
    publisher_epoch: publisherEpoch,
    heartbeat_seq: heartbeatSeq,
    delivery_seq: deliverySeq,
    healthy: true,
  });
}
