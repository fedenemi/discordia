import type { UnreadLiveControl } from './unreadLive';
import type {
  ConnectionAttempt,
  ReadJob,
  ScopeEntry,
} from './notificationSession.internal';
import { maximumCounter } from './notificationSession.internal';
import { NotificationSessionRecovery } from './notificationSessionRecovery';

type RecoveryControl = Extract<
  UnreadLiveControl,
  { type: 'notification.recovery_required.v1' }
>;

type ActiveControlsHost = Readonly<{
  scopes: () => Map<string, ScopeEntry>;
  recoveryScopes: () => Map<string, ScopeEntry>;
  suppressedScopes: () => Set<string>;
  recovery: NotificationSessionRecovery;
  enqueue: (scope: ScopeEntry, job: ReadJob) => void;
  denyScopes: (ids: readonly string[]) => void;
  suppressScopes: (ids: readonly string[]) => void;
  setError: (message: string) => void;
  reauthorizeSuppressed: (ids: readonly string[]) => void;
}>;

/** Applies active-feed controls and deduplicates repeated recovery requests. */
export class NotificationSessionActiveControls {
  private readonly seenRecoveries = new Set<string>();

  constructor(private readonly host: ActiveControlsHost) {}

  reset() {
    this.seenRecoveries.clear();
  }

  handle(
    attempt: ConnectionAttempt,
    control: UnreadLiveControl,
    armHeartbeat: () => void,
  ) {
    if (control.type === 'notification.error.v1') {
      this.handleError(control);
      return;
    }
    if (!attempt.ready) return;
    if (control.type === 'notification.invalidate.v1') {
      this.handleInvalidation(attempt, control);
    } else if (control.type === 'notification.scope_revoked.v1') {
      this.handleRevokedScope(attempt, control);
    } else if (control.type === 'notification.recovery_required.v1') {
      this.handleRecoveryRequired(attempt, control);
    } else if (control.type === 'notification.heartbeat.v1') {
      this.host.recovery.handleHeartbeat(attempt, control, armHeartbeat);
      if (control.healthy)
        this.host.reauthorizeSuppressed([...this.host.suppressedScopes()]);
    }
  }

  private handleError(
    control: Extract<UnreadLiveControl, { type: 'notification.error.v1' }>,
  ) {
    if (control.code === 'invalid_scope' && control.server_id) {
      this.host.denyScopes([control.server_id]);
    } else if (control.code === 'provider_unavailable') {
      const ids = control.server_id
        ? [control.server_id]
        : [...this.host.scopes().keys()];
      this.host.suppressScopes(ids);
      this.host.setError(
        'La actividad sin leer no está disponible por el momento.',
      );
    } else if (control.code === 'feed_unavailable') {
      this.host.scopes().forEach((scope) => {
        scope.health = 'stale';
      });
      this.host.setError(
        'La actividad sin leer no está disponible por el momento.',
      );
    } else if (
      control.code === 'scope_limit' ||
      control.code === 'bad_request'
    ) {
      this.host.setError('No se pudieron actualizar todos los indicadores.');
    }
  }

  private handleInvalidation(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.invalidate.v1' }>,
  ) {
    // ACK confirms receipt before scheduling HTTP work; it does not reconcile
    // unread state. Only the accepted snapshot result advances that coverage.
    const gap = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    const newer = this.host.recovery.isNewScopeReceipt(
      control.server_id,
      control.delivery_seq,
    );
    if (gap) {
      this.recoverAll(attempt, control.subscription_id, control.delivery_seq);
      return;
    }
    if (!newer) return;
    const scope = this.host.scopes().get(control.server_id);
    if (!scope || this.host.suppressedScopes().has(scope.id)) return;
    scope.receivedSeq = maximumCounter(scope.receivedSeq, control.delivery_seq);
    this.host.enqueue(scope, {
      kind: 'invalidation',
      remainingRetries: 3,
      retryIndex: 0,
    });
  }

  private handleRevokedScope(
    attempt: ConnectionAttempt,
    control: Extract<
      UnreadLiveControl,
      { type: 'notification.scope_revoked.v1' }
    >,
  ) {
    const gap = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    this.host.recovery.isNewScopeReceipt(
      control.server_id,
      control.delivery_seq,
    );
    if (gap)
      this.recoverAll(attempt, control.subscription_id, control.delivery_seq);
    this.host.denyScopes([control.server_id]);
  }

  private handleRecoveryRequired(
    attempt: ConnectionAttempt,
    control: RecoveryControl,
  ) {
    const gap = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    const wireIds = this.wireScopeIds(control);
    if (this.wasRecoverySeen(control, this.recoveryTarget(control, wireIds)))
      return;
    const ids = this.recoveryScopeIds(control, wireIds);
    this.recordScopeReceipts(ids, control.delivery_seq);
    if (control.reason === 'provider_unavailable') {
      this.suppressProviderUnavailable(ids, gap, control, attempt);
      return;
    }
    this.ackScopeReceipts(ids, control.delivery_seq);
    this.resyncRecovery(attempt, control, gap);
    this.startRecovery(ids, control, gap, attempt);
  }

  private wireScopeIds(control: RecoveryControl) {
    return 'all' in control
      ? [...this.host.scopes().keys()]
      : [...control.server_ids];
  }

  private recoveryTarget(control: RecoveryControl, ids: readonly string[]) {
    return 'all' in control ? 'all' : [...ids].sort().join(',');
  }

  private recoveryScopeIds(
    control: RecoveryControl,
    wireIds: readonly string[],
  ) {
    return control.reason === 'source_gap'
      ? [...this.host.recoveryScopes().keys()]
      : [...wireIds];
  }

  private recordScopeReceipts(ids: readonly string[], deliverySeq: string) {
    ids.forEach((id) => {
      const scope = this.host.scopes().get(id);
      if (scope)
        scope.receivedSeq = maximumCounter(scope.receivedSeq, deliverySeq);
    });
  }

  private suppressProviderUnavailable(
    ids: readonly string[],
    gap: boolean,
    control: RecoveryControl,
    attempt: ConnectionAttempt,
  ) {
    this.host.suppressScopes(ids);
    this.host.setError(
      'La actividad sin leer no está disponible por el momento.',
    );
    if (gap)
      this.host.recovery.startGap(
        [...this.host.recoveryScopes().keys()],
        control.delivery_seq,
        attempt,
      );
  }

  private ackScopeReceipts(ids: readonly string[], deliverySeq: string) {
    for (const id of ids) this.host.recovery.isNewScopeReceipt(id, deliverySeq);
  }

  private resyncRecovery(
    attempt: ConnectionAttempt,
    control: RecoveryControl,
    gap: boolean,
  ) {
    if (gap || control.reason === 'source_gap' || 'all' in control) {
      attempt.connection.resync({
        subscription_id: control.subscription_id,
        all: true,
      });
      return;
    }
    attempt.connection.resync({
      subscription_id: control.subscription_id,
      server_ids: control.server_ids,
    });
  }

  private startRecovery(
    ids: readonly string[],
    control: RecoveryControl,
    gap: boolean,
    attempt: ConnectionAttempt,
  ) {
    if (control.reason === 'source_gap') {
      this.host.recovery.noteSourceGap(ids, control.delivery_seq, attempt);
    } else if (gap) {
      this.host.recovery.startGap(
        [...this.host.recoveryScopes().keys()],
        control.delivery_seq,
        attempt,
      );
    } else {
      this.host.recovery.startScopedRecovery(
        ids,
        control.delivery_seq,
        attempt,
      );
    }
  }

  private recoverAll(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    deliverySeq: string,
  ) {
    attempt.connection.resync({ subscription_id: subscriptionId, all: true });
    this.host.recovery.startGap(
      [...this.host.recoveryScopes().keys()],
      deliverySeq,
      attempt,
    );
  }

  private wasRecoverySeen(control: RecoveryControl, target: string) {
    const key = `${control.subscription_id}\u0000${control.reason}\u0000${control.delivery_seq}\u0000${target}`;
    if (this.seenRecoveries.has(key)) return true;
    if (this.seenRecoveries.size >= 1_000) this.seenRecoveries.clear();
    this.seenRecoveries.add(key);
    return false;
  }
}
