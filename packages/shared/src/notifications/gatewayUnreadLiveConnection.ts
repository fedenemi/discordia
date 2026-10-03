import { getActiveSession } from '../auth/activeSession';
import { UnreadError } from './unread';
import type {
  UnreadLiveAdapter,
  UnreadLiveConnection,
  UnreadLiveControl,
  UnreadLiveListener,
  UnreadReceipt,
} from './unreadLive';
import {
  COMMAND_RETRIES,
  COMMAND_TIMEOUT_MS,
  MAX_ACTIVE_SCOPES,
  MAX_FRAME_BYTES,
  MAX_SCOPES_PER_COMMAND,
  TRANSPORT_TIMEOUT_MS,
  parseControl,
  secureUuid,
  socketUrl,
  utf8Length,
  validCounter,
  validIds,
  validUuid,
  type PendingCommand,
  type SocketFactory,
  type WireCommand,
} from './gatewayUnreadLiveProtocol';

type Identity = Readonly<{ userId: string; sessionId: string }>;
type CreateId = () => string;
type SubscriptionStateControl = Extract<
  UnreadLiveControl,
  {
    type:
      | 'notification.invalidate.v1'
      | 'notification.scope_revoked.v1'
      | 'notification.recovery_required.v1'
      | 'notification.heartbeat.v1';
  }
>;

function clearPending(entry: PendingCommand) {
  if (entry.timeout) clearTimeout(entry.timeout);
  if (entry.retry) clearTimeout(entry.retry);
}

export function connectGatewayUnreadLive(
  apiBaseUrl: string,
  openSocket: SocketFactory,
  listener: UnreadLiveListener,
  signal: AbortSignal,
  createId: CreateId = secureUuid,
): UnreadLiveConnection {
  // The authenticated session owner supplies token rotation; each socket only
  // samples the current credential and remains bound to that session identity.
  const session = getActiveSession();
  if (!session) throw new UnreadError('session_expired');
  if (signal.aborted) throw new UnreadError('network_error');
  const socket = openSocket(socketUrl(apiBaseUrl), session.accessToken);
  const client = new GatewayUnreadLiveConnection(
    socket,
    session.identity,
    listener,
    signal,
    createId,
  );
  client.start();
  return client.connection;
}

class GatewayUnreadLiveConnection {
  readonly connection: UnreadLiveConnection;
  private closed = false;
  private transportConnected = false;
  private desiredIds: string[] = [];
  private desiredGeneration = '0';
  private readonly pending = new Map<string, PendingCommand>();
  private readonly subscriptionScopes = new Map<string, Set<string>>();
  private readonly scopeSubscription = new Map<string, string>();
  private transportTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly socket: WebSocket,
    private readonly identity: Identity,
    private readonly listener: UnreadLiveListener,
    private readonly signal: AbortSignal,
    private readonly createId: CreateId,
  ) {
    this.connection = this.createPublicConnection();
  }

  start() {
    this.signal.addEventListener('abort', this.onAbort, { once: true });
    this.listener.onStatus('connecting');
    this.transportTimer = setTimeout(() => {
      if (!this.transportConnected)
        this.fail('Notification transport timed out');
    }, TRANSPORT_TIMEOUT_MS);
    this.socket.onopen = this.onSocketOpen;
    this.socket.onmessage = this.onSocketMessage;
    this.socket.onerror = this.onSocketError;
    this.socket.onclose = this.onSocketClose;
    if (this.signal.aborted) this.close();
  }

  private createPublicConnection(): UnreadLiveConnection {
    return {
      setScopes: (ids, generation) => this.setScopes(ids, generation),
      ack: (receipt) => this.ack(receipt),
      resync: (target) => this.resync(target),
      close: () => this.close(),
    };
  }

  private sameSession() {
    const current = getActiveSession();
    return Boolean(
      current &&
      current.identity.userId === this.identity.userId &&
      current.identity.sessionId === this.identity.sessionId,
    );
  }

  private onAbort = () => this.close();

  private onSocketOpen = () => {
    if (!this.closed && !this.sameSession()) this.close();
  };

  private onSocketError = () => {
    if (this.closed) return;
    this.listener.onStatus('error');
    this.close();
  };

  private onSocketClose = () => {
    if (!this.closed) this.close();
  };

  private onSocketMessage = (event: MessageEvent) => this.onMessage(event);

  private fail(message: string) {
    if (this.closed) return;
    if (this.sameSession()) this.listener.onError(new Error(message));
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    // Closing retires transport and command work together so late timers or
    // callbacks cannot satisfy a later subscription generation.
    if (this.transportTimer) clearTimeout(this.transportTimer);
    this.pending.forEach(clearPending);
    this.pending.clear();
    this.signal.removeEventListener('abort', this.onAbort);
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onerror = null;
    this.socket.onclose = null;
    try {
      this.socket.close();
    } catch {
      /* best-effort socket shutdown */
    }
    this.listener.onStatus('closed');
  }

  private setScopes(serverIds: readonly string[], generation: string) {
    const next = [...new Set(serverIds)].sort();
    if (
      next.length > MAX_ACTIVE_SCOPES ||
      next.some((id) => !validUuid(id)) ||
      !validCounter(generation)
    ) {
      this.listener.onError(
        new Error('Notification scope or generation limit exceeded'),
      );
      return;
    }
    if (this.sameScopes(next, generation)) return;
    const previous = this.desiredIds;
    this.cancelCommands();
    this.desiredIds = next;
    this.desiredGeneration = generation;
    if (!this.transportConnected) return;
    const removed = this.removedScopes(previous, next);
    if (removed.length) this.queue('unsubscribe', removed, generation);
    if (next.length) this.queue('subscribe', next, generation);
  }

  private sameScopes(next: readonly string[], generation: string) {
    return (
      next.length === this.desiredIds.length &&
      next.every((id, index) => id === this.desiredIds[index]) &&
      generation === this.desiredGeneration
    );
  }

  private removedScopes(previous: readonly string[], next: readonly string[]) {
    return [
      ...new Set([
        ...previous.filter((id) => !next.includes(id)),
        ...[...this.scopeSubscription.keys()].filter(
          (id) => !next.includes(id),
        ),
      ]),
    ].sort();
  }

  private ack(receipt: UnreadReceipt) {
    if (
      this.closed ||
      !this.sameSession() ||
      !validUuid(receipt.subscription_id) ||
      !validCounter(receipt.delivery_seq) ||
      !this.acceptsSubscription(receipt.subscription_id)
    )
      return;
    if (
      receipt.publisher_epoch &&
      (!validUuid(receipt.publisher_epoch) ||
        !validCounter(receipt.heartbeat_seq))
    )
      return;
    const checkpoint = receipt.publisher_epoch
      ? {
          publisher_epoch: receipt.publisher_epoch,
          heartbeat_seq: receipt.heartbeat_seq,
        }
      : {};
    this.sendImmediate({
      type: 'notification.ack.v1',
      ...receipt,
      ...checkpoint,
    });
  }

  private resync(target: Parameters<UnreadLiveConnection['resync']>[0]) {
    if (
      this.closed ||
      !this.sameSession() ||
      !this.acceptsSubscription(target.subscription_id)
    )
      return;
    if ('all' in target && target.all === true) {
      this.sendImmediate({
        type: 'notification.resync.v1',
        subscription_id: target.subscription_id,
        all: true,
      });
      return;
    }
    const ids = 'server_ids' in target ? target.server_ids : undefined;
    if (
      !validIds(ids) ||
      ids.some((id) => !this.acceptsSubscription(target.subscription_id, id))
    )
      return;
    this.sendImmediate({
      type: 'notification.resync.v1',
      subscription_id: target.subscription_id,
      server_ids: ids,
    });
  }

  private sendImmediate(command: Record<string, unknown>) {
    if (!this.transportConnected || this.socket.readyState !== WebSocket.OPEN)
      return;
    try {
      this.socket.send(JSON.stringify(command));
    } catch {
      this.fail('Notification command could not be sent');
    }
  }

  private queue(
    kind: PendingCommand['kind'],
    ids: readonly string[],
    generation: string,
  ) {
    for (let index = 0; index < ids.length; index += MAX_SCOPES_PER_COMMAND) {
      this.queuePage(
        kind,
        ids.slice(index, index + MAX_SCOPES_PER_COMMAND),
        generation,
      );
    }
  }

  private queuePage(
    kind: PendingCommand['kind'],
    page: readonly string[],
    generation: string,
  ) {
    // Responses are correlated by request ID, kind, and generation; an older
    // acknowledgement cannot make a newer desired scope set ready.
    const requestId = this.createId();
    const command: WireCommand =
      kind === 'subscribe'
        ? {
            type: 'notification.subscribe.v1',
            request_id: requestId,
            generation,
            server_ids: page,
          }
        : {
            type: 'notification.unsubscribe.v1',
            request_id: requestId,
            generation,
            server_ids: page,
          };
    const entry: PendingCommand = {
      command,
      kind,
      requestedIds: page,
      generation,
      deniedIds: new Set(),
      terminalErrorSeen: false,
      retryIndex: 0,
    };
    this.pending.set(requestId, entry);
    this.send(entry);
  }

  private send(entry: PendingCommand) {
    if (
      this.closed ||
      !this.transportConnected ||
      !this.sameSession() ||
      this.socket.readyState !== WebSocket.OPEN
    )
      return;
    try {
      this.socket.send(JSON.stringify(entry.command));
    } catch {
      this.fail('Notification command could not be sent');
      return;
    }
    entry.timeout = setTimeout(
      () => this.onCommandTimeout(entry),
      COMMAND_TIMEOUT_MS,
    );
  }

  private onCommandTimeout(entry: PendingCommand) {
    entry.timeout = undefined;
    if (this.closed || !this.pending.has(entry.command.request_id)) return;
    // A terminal per-scope error rules out retrying this page; a partial denial
    // keeps it pending only long enough to receive results for other requested scopes.
    if (entry.terminalErrorSeen || entry.retryIndex >= COMMAND_RETRIES.length) {
      this.fail('Notification readiness timed out');
      return;
    }
    this.scheduleRetry(entry);
  }

  private scheduleRetry(entry: PendingCommand) {
    if (entry.retryIndex >= COMMAND_RETRIES.length) {
      this.fail('Notification command retries exhausted');
      return;
    }
    clearPending(entry);
    entry.timeout = undefined;
    const delay = COMMAND_RETRIES[entry.retryIndex++];
    entry.retry = setTimeout(() => {
      entry.retry = undefined;
      this.send(entry);
    }, delay);
  }

  private cancelCommands() {
    this.pending.forEach(clearPending);
    this.pending.clear();
  }

  private onMessage(event: MessageEvent) {
    if (this.closed || !this.sameSession()) return;
    if (
      typeof event.data !== 'string' ||
      utf8Length(event.data) > MAX_FRAME_BYTES
    ) {
      this.fail('Malformed notification frame');
      return;
    }
    let control: ReturnType<typeof parseControl>;
    try {
      // The protocol parser owns untrusted frame validation; routing below only
      // handles the validated discriminated control union.
      control = parseControl(JSON.parse(event.data) as unknown);
    } catch {
      this.fail('Malformed notification control');
      return;
    }
    if (control === 'unknown') return;
    if (control === 'connected') {
      this.onTransportConnected();
      return;
    }
    if (!this.transportConnected) return;
    if (
      control.type === 'notification.ready.v1' ||
      control.type === 'notification.unsubscribed.v1'
    ) {
      this.handleCommandReady(control);
      return;
    }
    if (control.type === 'notification.error.v1') {
      this.handleCommandError(control);
      return;
    }
    this.forwardStateControl(control);
  }

  private onTransportConnected() {
    if (this.transportConnected) return;
    this.transportConnected = true;
    if (this.transportTimer) clearTimeout(this.transportTimer);
    this.transportTimer = undefined;
    this.listener.onStatus('open');
    if (this.desiredIds.length)
      this.queue('subscribe', this.desiredIds, this.desiredGeneration);
  }

  private handleCommandReady(
    control: Extract<
      UnreadLiveControl,
      { type: 'notification.ready.v1' | 'notification.unsubscribed.v1' }
    >,
  ) {
    const entry = this.pending.get(control.request_id);
    const expectedKind =
      control.type === 'notification.ready.v1' ? 'subscribe' : 'unsubscribe';
    if (
      !entry ||
      entry.kind !== expectedKind ||
      control.generation !== entry.generation
    )
      return;
    if (control.server_ids.some((id) => !entry.requestedIds.includes(id))) {
      this.fail('Gateway returned an unrequested notification scope');
      return;
    }
    clearPending(entry);
    this.pending.delete(control.request_id);
    if (control.type === 'notification.ready.v1') this.acceptScopes(control);
    else this.removeScopesFromSubscription(control);
    this.listener.onControl(control);
  }

  private acceptScopes(
    control: Extract<UnreadLiveControl, { type: 'notification.ready.v1' }>,
  ) {
    const granted =
      this.subscriptionScopes.get(control.subscription_id) ?? new Set<string>();
    for (const id of control.server_ids) {
      const previous = this.scopeSubscription.get(id);
      if (previous && previous !== control.subscription_id)
        this.removeSubscriptionScope(previous, id);
      granted.add(id);
      this.scopeSubscription.set(id, control.subscription_id);
    }
    this.subscriptionScopes.set(control.subscription_id, granted);
  }

  private removeScopesFromSubscription(
    control: Extract<
      UnreadLiveControl,
      { type: 'notification.unsubscribed.v1' }
    >,
  ) {
    for (const id of control.server_ids) {
      if (this.scopeSubscription.get(id) === control.subscription_id)
        this.scopeSubscription.delete(id);
      this.removeSubscriptionScope(control.subscription_id, id);
    }
  }

  private removeSubscriptionScope(subscriptionId: string, id: string) {
    const ids = this.subscriptionScopes.get(subscriptionId);
    ids?.delete(id);
    if (ids?.size === 0) this.subscriptionScopes.delete(subscriptionId);
  }

  private handleCommandError(
    control: Extract<UnreadLiveControl, { type: 'notification.error.v1' }>,
  ) {
    const entry = this.pending.get(control.request_id);
    if (
      !entry ||
      (control.server_id && !entry.requestedIds.includes(control.server_id))
    )
      return;
    if (control.code === 'invalid_scope') {
      this.handleInvalidScope(entry, control);
      return;
    }
    this.settleTerminalError(entry, control);
  }

  private handleInvalidScope(
    entry: PendingCommand,
    control: Extract<UnreadLiveControl, { type: 'notification.error.v1' }>,
  ) {
    if (entry.timeout) clearTimeout(entry.timeout);
    if (entry.retry) clearTimeout(entry.retry);
    entry.timeout = undefined;
    entry.retry = undefined;
    entry.terminalErrorSeen = true;
    if (control.server_id) entry.deniedIds.add(control.server_id);
    this.listener.onControl(control);
    if (!this.pending.has(entry.command.request_id)) return;
    if (entry.deniedIds.size === entry.requestedIds.length) {
      this.pending.delete(entry.command.request_id);
      return;
    }
    entry.timeout = setTimeout(
      () => this.onCommandTimeout(entry),
      COMMAND_TIMEOUT_MS,
    );
  }

  private settleTerminalError(
    entry: PendingCommand,
    control: Extract<UnreadLiveControl, { type: 'notification.error.v1' }>,
  ) {
    if (!control.retryable) {
      // A non-retryable gateway decision ends this command instead of consuming
      // the transport retry budget for a permanent rejection.
      clearPending(entry);
      this.pending.delete(control.request_id);
      this.listener.onControl(control);
      return;
    }
    // Retryable command errors keep the request correlation entry alive so the
    // same request ID can retry within its bounded backoff budget.
    if (entry.timeout) clearTimeout(entry.timeout);
    entry.timeout = undefined;
    this.listener.onControl(control);
    if (!this.pending.has(control.request_id)) return;
    this.scheduleRetry(entry);
  }

  private forwardStateControl(control: SubscriptionStateControl) {
    if (!this.acceptsSubscription(control.subscription_id)) return;
    if (
      'server_id' in control &&
      !this.acceptsSubscription(control.subscription_id, control.server_id)
    )
      return;
    if (
      'server_ids' in control &&
      !('all' in control) &&
      control.server_ids.some(
        (id) => !this.acceptsSubscription(control.subscription_id, id),
      )
    )
      return;
    this.listener.onControl(control);
  }

  private acceptsSubscription(subscriptionId: string, serverId?: string) {
    const ids = this.subscriptionScopes.get(subscriptionId);
    return Boolean(
      ids && (serverId === undefined ? ids.size > 0 : ids.has(serverId)),
    );
  }
}

export function createGatewayUnreadLiveConnector(
  apiBaseUrl: string,
  openSocket: SocketFactory,
  createId: CreateId = secureUuid,
): UnreadLiveAdapter {
  return {
    connect: (listener, signal) =>
      connectGatewayUnreadLive(
        apiBaseUrl,
        openSocket,
        listener,
        signal,
        createId,
      ),
  };
}
