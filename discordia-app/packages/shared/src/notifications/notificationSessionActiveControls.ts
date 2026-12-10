import type { UnreadLiveControl } from './unreadLive';
import type {
  ConnectionAttempt,
  ReadJob,
  ScopeEntry,
} from './notificationSession.internal';
import { isNewerCounter, maximumCounter } from './notificationSession.internal';
import { NotificationSessionRecovery } from './notificationSessionRecovery';

type RecoveryControl = Extract<
  UnreadLiveControl,
  { type: 'notification.recovery_required.v1' }
>;
type RecoveryControlScopes = Readonly<{
  allIds: readonly string[];
  ids: readonly string[];
  freshIds: readonly string[];
}>;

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

/**
 * Applies validated controls for the active subscription. Receipt ACKs only move
 * forward over frames actually received. A recovery control requests bounded
 * snapshots; only a locally observed delivery gap sends resync. Subscription and
 * scope fences remain owned by the coordinator and recovery manager.
 */
export class NotificationSessionActiveControls {
  private recoveryControlTarget?: string;
  private recoveryControlAttemptId?: number;
  private recoveryControlEpoch?: string;
  private recoveryControlSequence?: string;
  private recoveryControlHealthy = false;
  private readonly pendingRecoveryControls = new Map<string, string>();

  constructor(private readonly host: ActiveControlsHost) {}

  resetRecoveryControlBarrier() {
    this.recoveryControlTarget = undefined;
    this.recoveryControlAttemptId = undefined;
    this.recoveryControlEpoch = undefined;
    this.recoveryControlSequence = undefined;
    this.recoveryControlHealthy = false;
    this.pendingRecoveryControls.clear();
  }

  hasPendingRecoveryControl() {
    return this.recoveryControlTarget !== undefined;
  }

  noteRecoveryControl(
    ids: readonly string[],
    target: string,
    attempt: ConnectionAttempt,
  ) {
    if (!ids.length) return;
    this.recoveryControlAttemptId = attempt.id;
    this.recoveryControlTarget = maximumCounter(
      this.recoveryControlTarget ?? '0',
      target,
    );
    this.recoveryControlEpoch = attempt.heartbeatEpoch;
    this.recoveryControlSequence = attempt.heartbeatSeq;
    this.recoveryControlHealthy = false;
    ids.forEach((id) =>
      this.pendingRecoveryControls.set(
        id,
        maximumCounter(this.pendingRecoveryControls.get(id) ?? '0', target),
      ),
    );
    ids.forEach((id) => {
      if (this.host.recovery.snapshotCovers(id, target))
        this.noteRecoveryControlSnapshot(id, target);
    });
  }

  noteRecoveryControlSnapshot(scopeId: string, target: string) {
    const required = this.pendingRecoveryControls.get(scopeId);
    if (required === undefined || isNewerCounter(required, target)) return;
    this.pendingRecoveryControls.delete(scopeId);
    this.finishRecoveryControlBarrier();
  }

  removeRecoveryControlScopes(ids: readonly string[]) {
    ids.forEach((id) => this.pendingRecoveryControls.delete(id));
    this.finishRecoveryControlBarrier();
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
      const checkpointAdvanced = this.host.recovery.handleHeartbeat(
        attempt,
        control,
        armHeartbeat,
      );
      if (
        this.noteRecoveryControlHeartbeat(attempt, control, checkpointAdvanced)
      )
        this.host.recovery.recoveryControlBarrierChanged();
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
    const receipt = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    if (!receipt.newer) return;
    const newer = this.host.recovery.isNewScopeReceipt(
      control.server_id,
      control.delivery_seq,
    );
    if (receipt.gap) {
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
    const receipt = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    if (
      !receipt.newer ||
      !this.host.recovery.isNewScopeReceipt(
        control.server_id,
        control.delivery_seq,
      )
    )
      return;
    if (receipt.gap)
      this.recoverAll(attempt, control.subscription_id, control.delivery_seq);
    this.host.denyScopes([control.server_id]);
  }

  private handleRecoveryRequired(
    attempt: ConnectionAttempt,
    control: RecoveryControl,
  ) {
    const receipt = this.host.recovery.recordStateReceipt(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    if (!receipt.newer) return;
    const scopes = this.receiveRecoveryControlScopes(control, receipt.gap);
    const resyncPending = attempt.recoveryRequestPending;
    attempt.recoveryRequestPending = false;
    const shouldResync = receipt.gap && !resyncPending;
    // A recovery control is the server's instruction to reconcile its selected
    // scopes. Its reason and selector do not request a resync; only a delivery
    // gap observed locally does. Keep the server's scope selector for normal
    // controls so a scoped recovery stays bounded.
    if (control.reason === 'provider_unavailable') {
      this.suppressProviderUnavailable(
        scopes.ids,
        receipt.gap,
        control,
        attempt,
      );
      if (shouldResync) this.requestResync(attempt, control.subscription_id);
      return;
    }
    if (this.noteSourceGapControl(attempt, control, scopes.freshIds)) {
      if (shouldResync) this.requestResync(attempt, control.subscription_id);
      return;
    }
    this.startRecoveryControl(attempt, control, receipt.gap, scopes);
    if (shouldResync) this.requestResync(attempt, control.subscription_id);
  }

  private receiveRecoveryControlScopes(control: RecoveryControl, gap: boolean) {
    const allIds = [...this.host.recoveryScopes().keys()];
    const selected = gap ? allIds : this.wireScopeIds(control);
    const ids = selected.filter((id) => this.host.recoveryScopes().has(id));
    const freshIds = ids.filter((id) =>
      this.host.recovery.isNewScopeReceipt(id, control.delivery_seq),
    );
    this.recordScopeReceipts(freshIds, control.delivery_seq);
    return { allIds, ids, freshIds };
  }

  private noteSourceGapControl(
    attempt: ConnectionAttempt,
    control: RecoveryControl,
    freshIds: readonly string[],
  ) {
    if (control.reason !== 'source_gap' || !('all' in control)) return false;
    if (this.host.recovery.hasSourceIncident()) {
      this.host.recovery.noteSourceGap(
        freshIds,
        control.delivery_seq,
        attempt,
        true,
      );
      return true;
    }
    this.host.recovery.rememberSourceGapReceipt(
      control.delivery_seq,
      attempt,
      true,
    );
    return false;
  }

  private startRecoveryControl(
    attempt: ConnectionAttempt,
    control: RecoveryControl,
    gap: boolean,
    scopes: RecoveryControlScopes,
  ) {
    const ids = gap ? scopes.allIds : scopes.freshIds;
    if (!ids.length) return;
    this.noteRecoveryControl(ids, control.delivery_seq, attempt);
    if (gap)
      this.host.recovery.startGap(ids, control.delivery_seq, attempt, true);
    else
      this.host.recovery.startScopedRecovery(
        ids,
        control.delivery_seq,
        attempt,
      );
  }

  private wireScopeIds(control: RecoveryControl) {
    return 'all' in control
      ? [...this.host.recoveryScopes().keys()]
      : [...control.server_ids];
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

  private requestResync(attempt: ConnectionAttempt, subscriptionId: string) {
    if (attempt.recoveryRequestPending) return;
    attempt.recoveryRequestPending = true;
    attempt.connection.resync({ subscription_id: subscriptionId, all: true });
  }

  private recoverAll(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    deliverySeq: string,
  ) {
    this.host.recovery.startGap(
      [...this.host.recoveryScopes().keys()],
      deliverySeq,
      attempt,
      true,
    );
    this.requestResync(attempt, subscriptionId);
  }

  private noteRecoveryControlHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    checkpointAdvanced: boolean,
  ) {
    if (
      !control.healthy ||
      !checkpointAdvanced ||
      this.recoveryControlAttemptId !== attempt.id ||
      this.recoveryControlTarget === undefined ||
      isNewerCounter(this.recoveryControlTarget, control.delivery_seq)
    )
      return false;
    const afterReceipt =
      this.recoveryControlEpoch === undefined ||
      this.recoveryControlEpoch !== attempt.heartbeatEpoch ||
      this.recoveryControlSequence === undefined ||
      BigInt(attempt.heartbeatSeq ?? '0') >
        BigInt(this.recoveryControlSequence);
    if (!afterReceipt) return false;
    this.recoveryControlHealthy = true;
    return this.finishRecoveryControlBarrier();
  }

  private finishRecoveryControlBarrier() {
    if (
      !this.recoveryControlHealthy ||
      this.pendingRecoveryControls.size > 0 ||
      this.recoveryControlTarget === undefined
    )
      return false;
    this.resetRecoveryControlBarrier();
    return true;
  }
}
