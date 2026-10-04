import { vi } from 'vitest';
import { getActiveSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import type {
  UnreadLiveAdapter,
  UnreadLiveControl,
  UnreadLiveListener,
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
