/** Client-facing DIS-272 controls. Counters stay decimal strings across the
 * transport boundary; implementation must validate them before notifying callers.
 */
type Subscription = Readonly<{ subscription_id: string }>;
type ScopeTarget =
  | Readonly<{ all: true; server_ids?: never }>
  | Readonly<{ server_ids: readonly string[]; all?: never }>;
export type UnreadRecoveryReason =
  | 'source_gap'
  | 'queue_reset'
  | 'overflow'
  | 'publisher_stale'
  | 'provider_unavailable';
export type UnreadLiveControl =
  | (Subscription &
      Readonly<{
        type: 'notification.ready.v1';
        request_id: string;
        generation: string;
        server_ids: readonly string[];
      }>)
  | (Subscription &
      Readonly<{
        type: 'notification.unsubscribed.v1';
        request_id: string;
        generation: string;
        server_ids: readonly string[];
      }>)
  | (Subscription &
      Readonly<{
        type: 'notification.invalidate.v1';
        server_id: string;
        delivery_seq: string;
      }>)
  | (Subscription &
      Readonly<{
        type: 'notification.scope_revoked.v1';
        server_id: string;
        delivery_seq: string;
      }>)
  | (Subscription &
      ScopeTarget &
      Readonly<{
        type: 'notification.recovery_required.v1';
        reason: UnreadRecoveryReason;
        delivery_seq: string;
      }>)
  | (Subscription &
      Readonly<{
        type: 'notification.heartbeat.v1';
        publisher_epoch: string;
        heartbeat_seq: string;
        delivery_seq: string;
        healthy: boolean;
      }>)
  | Readonly<{
      type: 'notification.error.v1';
      request_id: string;
      code:
        | 'invalid_scope'
        | 'scope_limit'
        | 'provider_unavailable'
        | 'feed_unavailable'
        | 'bad_request';
      retryable: boolean;
      server_id?: string;
    }>;

export type UnreadReceipt = Subscription &
  Readonly<{ delivery_seq: string }> &
  (
    | Readonly<{ publisher_epoch: string; heartbeat_seq: string }>
    | Readonly<{ publisher_epoch?: never; heartbeat_seq?: never }>
  );

export type UnreadLiveListener = Readonly<{
  onControl(control: UnreadLiveControl): void;
  onStatus(status: 'connecting' | 'open' | 'error' | 'closed'): void;
  onError(error: unknown): void;
}>;

export type UnreadLiveConnection = Readonly<{
  /** Desired full set; the adapter owns 100-ID command pages and response matching. */
  setScopes(serverIds: readonly string[], generation: string): void;
  ack(receipt: UnreadReceipt): void;
  resync(target: Subscription & ScopeTarget): void;
  close(): void;
}>;

export type UnreadLiveAdapter = Readonly<{
  /** Opens one attempt using current credentials. Session ownership controls retries. */
  connect(
    listener: UnreadLiveListener,
    signal: AbortSignal,
  ): UnreadLiveConnection;
}>;
