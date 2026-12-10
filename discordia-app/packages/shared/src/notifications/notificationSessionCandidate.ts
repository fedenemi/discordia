import type { UnreadLiveControl } from './unreadLive';
import type {
  ConnectionAttempt,
  ScopeEntry,
} from './notificationSession.internal';
import { isNewerCounter, maximumCounter } from './notificationSession.internal';

type CandidateHost = Readonly<{
  scopes: () => Map<string, ScopeEntry>;
  recoveryScopes: () => Map<string, ScopeEntry>;
  enqueueRead: (attempt: ConnectionAttempt, scopeId: string) => void;
  denyScopes: (ids: readonly string[]) => void;
  suppressScopes: (ids: readonly string[]) => void;
  closeAttempt: (attempt: ConnectionAttempt) => void;
  discard: (attempt: ConnectionAttempt) => void;
  finishReplacement: (attempt: ConnectionAttempt) => void;
}>;

type CandidateHeartbeatObservation = Readonly<{
  epochChanged: boolean;
  sequenceGap: boolean;
  deliveryAdvanced: boolean;
  statusChanged: boolean;
  checkpointAdvanced: boolean;
}>;

/**
 * Keeps candidate-token receipts, recovery coverage, and baselines isolated from
 * active state until authorized snapshots and fresh healthy checkpoints cover them.
 * Only observed delivery/checkpoint gaps request resync. A real unhealthy-source
 * interval keeps its initial and final barriers through promotion, while an ordinary
 * recovery control is a finite reconciliation instruction.
 */
export class NotificationSessionCandidate {
  constructor(private readonly host: CandidateHost) {}

  scopeAccepted(attempt: ConnectionAttempt, scopeId: string) {
    if (attempt.candidateRecoveryTarget !== undefined) {
      attempt.candidateRecoveryTargets.set(
        scopeId,
        attempt.candidateRecoveryTarget,
      );
      attempt.candidateRecoveryHealthy = false;
    }
    if (attempt.candidateSourceTarget === undefined) return;
    attempt.candidateSourceInitialPending.add(scopeId);
    attempt.candidateSourceInitialComplete = false;
    if (attempt.candidateSourceFinalControlSeen) {
      attempt.candidateSourceFinalPending.add(scopeId);
      attempt.candidateSourceFinalComplete = false;
    }
  }

  scopeRemoved(attempt: ConnectionAttempt, scopeId: string) {
    attempt.candidateRecoveryTargets.delete(scopeId);
    this.clearCandidateRecoveryIfCovered(attempt);
    attempt.candidateSourceInitialPending.delete(scopeId);
    attempt.candidateSourceFinalPending.delete(scopeId);
    if (attempt.candidateSourceTarget !== undefined)
      attempt.candidateSourceInitialComplete =
        attempt.candidateSourceInitialPending.size === 0;
    if (attempt.candidateSourceFinalControlSeen)
      attempt.candidateSourceFinalComplete =
        attempt.candidateSourceFinalPending.size === 0;
  }

  noteSnapshot(
    attempt: ConnectionAttempt,
    scopeId: string,
    target: string,
    rerunScheduled: boolean,
  ) {
    if (rerunScheduled) return;
    const recoveryTarget = attempt.candidateRecoveryTargets.get(scopeId);
    if (
      recoveryTarget !== undefined &&
      !isNewerCounter(recoveryTarget, target)
    ) {
      attempt.candidateRecoveryTargets.delete(scopeId);
      this.clearCandidateRecoveryIfCovered(attempt);
    }
    if (
      attempt.candidateSourceInitialPending.has(scopeId) &&
      attempt.candidateSourceInitialTarget !== undefined &&
      !isNewerCounter(attempt.candidateSourceInitialTarget, target)
    ) {
      attempt.candidateSourceInitialPending.delete(scopeId);
      attempt.candidateSourceInitialComplete =
        attempt.candidateSourceInitialPending.size === 0;
    }
    if (
      attempt.candidateSourceFinalPending.has(scopeId) &&
      attempt.candidateSourceFinalTarget !== undefined &&
      !isNewerCounter(attempt.candidateSourceFinalTarget, target)
    ) {
      attempt.candidateSourceFinalPending.delete(scopeId);
      attempt.candidateSourceFinalComplete =
        attempt.candidateSourceFinalPending.size === 0;
    }
  }

  handle(attempt: ConnectionAttempt, control: UnreadLiveControl) {
    if (control.type === 'notification.heartbeat.v1') {
      this.handleHeartbeat(attempt, control);
    } else if (control.type === 'notification.error.v1') {
      this.handleError(attempt, control);
    } else if (control.type === 'notification.invalidate.v1') {
      this.handleInvalidation(attempt, control);
    } else if (control.type === 'notification.scope_revoked.v1') {
      const receipt = this.ackState(
        attempt,
        control.subscription_id,
        control.delivery_seq,
      );
      if (!receipt.newer) return;
      attempt.candidateDenied.add(control.server_id);
      this.host.denyScopes([control.server_id]);
      if (receipt.gap)
        this.recoverCandidateGap(
          attempt,
          control.subscription_id,
          control.delivery_seq,
        );
      this.host.finishReplacement(attempt);
    } else if (control.type === 'notification.recovery_required.v1') {
      this.handleRecovery(attempt, control);
    }
  }

  private handleError(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.error.v1' }>,
  ) {
    if (control.code === 'invalid_scope' && control.server_id) {
      attempt.candidateDenied.add(control.server_id);
      this.host.denyScopes([control.server_id]);
      this.host.finishReplacement(attempt);
    } else if (
      control.code === 'provider_unavailable' ||
      control.code === 'feed_unavailable'
    ) {
      attempt.candidateFailed = true;
      this.host.closeAttempt(attempt);
      this.host.discard(attempt);
    }
  }

  private handleRecovery(
    attempt: ConnectionAttempt,
    control: Extract<
      UnreadLiveControl,
      { type: 'notification.recovery_required.v1' }
    >,
  ) {
    const receipt = this.ackState(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    if (!receipt.newer) return;
    const pendingResync = attempt.recoveryRequestPending;
    attempt.recoveryRequestPending = false;
    const shouldResync = receipt.gap && !pendingResync;
    const selected = receipt.gap
      ? this.sourceScopeIds(attempt)
      : 'all' in control
        ? this.acceptedScopeIds(attempt, [...this.host.scopes().keys()])
        : this.acceptedScopeIds(attempt, [...control.server_ids]);
    const ids = selected.filter((id) => this.host.recoveryScopes().has(id));
    if (control.reason === 'provider_unavailable') {
      this.host.suppressScopes(ids);
      attempt.candidateFailed = true;
      this.host.closeAttempt(attempt);
      this.host.discard(attempt);
      return;
    }
    if (
      control.reason === 'source_gap' &&
      'all' in control &&
      attempt.candidateSourceTarget !== undefined
    ) {
      this.noteSourceControl(attempt, control.delivery_seq, ids, true);
      if (shouldResync)
        this.requestCandidateResync(attempt, control.subscription_id);
      return;
    }
    if (control.reason === 'source_gap' && 'all' in control)
      attempt.candidateSourceGapReceipt = {
        deliverySeq: control.delivery_seq,
        all: true,
      };
    this.trackCandidateRecovery(attempt, ids, control.delivery_seq);
    ids.forEach((id) => this.host.enqueueRead(attempt, id));
    if (receipt.gap) this.host.finishReplacement(attempt);
    if (shouldResync)
      this.requestCandidateResync(attempt, control.subscription_id);
  }

  canPromote(attempt: ConnectionAttempt) {
    // Keep the old subscription open until this candidate drains every recovery
    // snapshot and healthy-checkpoint fence in its own counter space.
    if (
      attempt.candidateRecoveryTargets.size > 0 ||
      (attempt.candidateRecoveryTarget !== undefined &&
        !attempt.candidateRecoveryHealthy)
    )
      return false;
    if (attempt.candidateSourceTarget === undefined) return true;
    return (
      attempt.candidateSourceInitialComplete &&
      attempt.candidateSourceFinalControlSeen &&
      attempt.candidateSourceFinalComplete &&
      attempt.candidateSourceHealthy
    );
  }

  private handleInvalidation(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.invalidate.v1' }>,
  ) {
    const receipt = this.ackState(
      attempt,
      control.subscription_id,
      control.delivery_seq,
    );
    if (!receipt.newer) return;
    if (receipt.gap) {
      this.recoverCandidateGap(
        attempt,
        control.subscription_id,
        control.delivery_seq,
      );
      return;
    }
    this.host.enqueueRead(attempt, control.server_id);
  }

  private recoverCandidateGap(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    target: string,
  ) {
    const ids = this.sourceScopeIds(attempt);
    this.trackCandidateRecovery(attempt, ids, target);
    ids.forEach((id) => this.host.enqueueRead(attempt, id));
    this.requestCandidateResync(attempt, subscriptionId);
  }

  private requestCandidateResync(
    attempt: ConnectionAttempt,
    subscriptionId: string,
  ) {
    if (attempt.recoveryRequestPending) return;
    attempt.recoveryRequestPending = true;
    attempt.connection.resync({ subscription_id: subscriptionId, all: true });
  }

  private trackCandidateRecovery(
    attempt: ConnectionAttempt,
    ids: readonly string[],
    target: string,
  ) {
    attempt.candidateRecoveryTarget = maximumCounter(
      attempt.candidateRecoveryTarget ?? '0',
      target,
    );
    attempt.candidateRecoveryCheckpointEpoch = attempt.heartbeatEpoch;
    attempt.candidateRecoveryCheckpointSequence = attempt.heartbeatSeq;
    attempt.candidateRecoveryHealthy = false;
    ids.forEach((id) => {
      attempt.candidateRecoveryTargets.set(
        id,
        maximumCounter(attempt.candidateRecoveryTargets.get(id) ?? '0', target),
      );
    });
  }

  private noteCandidateRecoveryCheckpoint(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    observation: CandidateHeartbeatObservation,
  ) {
    if (
      !control.healthy ||
      !observation.checkpointAdvanced ||
      attempt.candidateRecoveryTarget === undefined ||
      isNewerCounter(attempt.candidateRecoveryTarget, control.delivery_seq)
    )
      return;
    const afterReceipt =
      attempt.candidateRecoveryCheckpointEpoch === undefined ||
      attempt.candidateRecoveryCheckpointEpoch !== attempt.heartbeatEpoch ||
      attempt.candidateRecoveryCheckpointSequence === undefined ||
      BigInt(attempt.heartbeatSeq ?? '0') >
        BigInt(attempt.candidateRecoveryCheckpointSequence);
    if (!afterReceipt) return;
    attempt.candidateRecoveryHealthy = true;
    this.clearCandidateRecoveryIfCovered(attempt);
  }

  private clearCandidateRecoveryIfCovered(attempt: ConnectionAttempt) {
    if (
      attempt.candidateRecoveryTarget === undefined ||
      !attempt.candidateRecoveryHealthy ||
      attempt.candidateRecoveryTargets.size > 0
    )
      return;
    attempt.candidateRecoveryTarget = undefined;
    attempt.candidateRecoveryCheckpointEpoch = undefined;
    attempt.candidateRecoveryCheckpointSequence = undefined;
    attempt.candidateRecoveryHealthy = false;
  }

  private handleHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ) {
    const observation = this.acceptHeartbeat(attempt, control);
    if (!observation) return;
    const target = maximumCounter(
      attempt.heartbeatDelivery,
      attempt.receivedDelivery,
    );
    if (
      control.healthy &&
      observation.checkpointAdvanced &&
      attempt.candidateSourceTarget === undefined
    )
      attempt.candidateSourceGapReceipt = undefined;
    if (control.healthy)
      this.noteHealthyCheckpoint(attempt, target, observation);
    else this.noteUnhealthyCheckpoint(attempt, target, observation);
    this.resyncCandidate(attempt, control, observation);
    this.noteCandidateRecoveryCheckpoint(attempt, control, observation);
    this.host.finishReplacement(attempt);
  }

  private acceptHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ): CandidateHeartbeatObservation | undefined {
    const first =
      attempt.heartbeatSeq === undefined ||
      attempt.heartbeatEpoch === undefined;
    const epochChanged =
      !first && attempt.heartbeatEpoch !== control.publisher_epoch;
    const stale =
      !first &&
      !epochChanged &&
      BigInt(control.heartbeat_seq) < BigInt(attempt.heartbeatSeq!);
    if (stale) return undefined;
    const sequenceGap =
      !first &&
      !epochChanged &&
      BigInt(control.heartbeat_seq) > BigInt(attempt.heartbeatSeq!) + 1n;
    const newer =
      first ||
      epochChanged ||
      BigInt(control.heartbeat_seq) > BigInt(attempt.heartbeatSeq!);
    const statusChanged = attempt.heartbeatHealthy !== control.healthy;
    const deliveryAdvanced = isNewerCounter(
      control.delivery_seq,
      attempt.heartbeatDelivery,
    );
    if (newer || statusChanged) attempt.heartbeatHealthy = control.healthy;
    if (newer || deliveryAdvanced) {
      attempt.heartbeatEpoch = control.publisher_epoch;
      if (newer) attempt.heartbeatSeq = control.heartbeat_seq;
      attempt.heartbeatDelivery = maximumCounter(
        attempt.heartbeatDelivery,
        control.delivery_seq,
      );
    }
    this.ackHeartbeat(attempt, control);
    return {
      epochChanged,
      sequenceGap,
      deliveryAdvanced,
      statusChanged,
      checkpointAdvanced: newer,
    };
  }

  private noteUnhealthyCheckpoint(
    attempt: ConnectionAttempt,
    target: string,
    observation: CandidateHeartbeatObservation,
  ) {
    attempt.candidateSourceInitialCheckpointCaughtUp = false;
    const previous = attempt.candidateSourceTarget;
    const newInterval = previous === undefined || observation.statusChanged;
    if (newInterval) {
      this.startSourceInterval(attempt, target, previous);
    } else if (isNewerCounter(target, previous)) {
      attempt.candidateSourceInitialControlSeen = false;
      this.startSourceInitialRead(attempt, target);
    } else if (
      (observation.statusChanged || observation.checkpointAdvanced) &&
      attempt.candidateSourceFinalControlSeen
    ) {
      this.clearSourceFinalControl(attempt);
    }
    attempt.candidateSourceHealthy = false;
  }

  private startSourceInterval(
    attempt: ConnectionAttempt,
    target: string,
    previous?: string,
  ) {
    const priorControl = attempt.candidateSourceGapReceipt;
    const initialControlSeen =
      priorControl?.all === true &&
      !isNewerCounter(priorControl.deliverySeq, target);
    attempt.candidateSourceGapReceipt = undefined;
    attempt.candidateSourceInitialControlSeen = initialControlSeen;
    const ids = this.sourceScopeIds(attempt);
    const initialCovered =
      previous === undefined &&
      initialControlSeen &&
      ids.length > 0 &&
      ids.every(
        (id) =>
          !isNewerCounter(target, attempt.candidateCoverage.get(id) ?? '0'),
      );
    if (!initialCovered) {
      this.startSourceInitialRead(attempt, target, ids);
      return;
    }
    attempt.candidateSourceTarget = target;
    attempt.candidateSourceInitialTarget = target;
    attempt.candidateSourceInitialPending = new Set();
    attempt.candidateSourceInitialComplete = true;
    this.clearSourceFinalControl(attempt);
  }

  private noteHealthyCheckpoint(
    attempt: ConnectionAttempt,
    target: string,
    observation: CandidateHeartbeatObservation,
  ) {
    if (attempt.candidateSourceTarget === undefined) return;
    if (isNewerCounter(target, attempt.candidateSourceTarget))
      this.startSourceInitialRead(attempt, target);
    if (
      !attempt.candidateSourceInitialControlSeen &&
      !isNewerCounter(attempt.candidateSourceTarget, target)
    )
      attempt.candidateSourceInitialCheckpointCaughtUp = true;
    if (!attempt.candidateSourceFinalControlSeen) return;
    const afterFinalControl =
      attempt.candidateSourceFinalControlSequence === undefined ||
      attempt.candidateSourceFinalControlEpoch !== attempt.heartbeatEpoch ||
      (observation.checkpointAdvanced &&
        BigInt(attempt.heartbeatSeq ?? '0') >
          BigInt(attempt.candidateSourceFinalControlSequence));
    attempt.candidateSourceHealthy =
      afterFinalControl &&
      !isNewerCounter(attempt.candidateSourceTarget, target);
  }

  private noteSourceControl(
    attempt: ConnectionAttempt,
    deliverySeq: string,
    ids: readonly string[],
    all: boolean,
  ) {
    const target = maximumCounter(deliverySeq, attempt.receivedDelivery);
    const previousTarget = attempt.candidateSourceTarget ?? '0';
    const newerTarget = isNewerCounter(target, previousTarget);
    const finalControl =
      attempt.candidateSourceInitialCheckpointCaughtUp ||
      attempt.candidateSourceHealthy ||
      (all && attempt.candidateSourceInitialControlSeen && newerTarget);
    attempt.candidateSourceTarget = maximumCounter(previousTarget, target);
    if (finalControl) {
      this.startSourceFinalRead(attempt, ids);
    } else {
      attempt.candidateSourceInitialControlSeen = true;
      attempt.candidateSourceInitialCheckpointCaughtUp = false;
      if (newerTarget) attempt.candidateSourceInitialComplete = false;
      this.startSourceInitialRead(attempt, attempt.candidateSourceTarget, ids);
    }
  }

  private startSourceInitialRead(
    attempt: ConnectionAttempt,
    target: string,
    ids: readonly string[] = this.sourceScopeIds(attempt),
  ) {
    attempt.candidateSourceInitialCheckpointCaughtUp = false;
    attempt.candidateSourceTarget = maximumCounter(
      attempt.candidateSourceTarget ?? '0',
      target,
    );
    attempt.candidateSourceInitialTarget = attempt.candidateSourceTarget;
    attempt.candidateSourceInitialPending = new Set(ids);
    attempt.candidateSourceInitialComplete = ids.length === 0;
    this.clearSourceFinalControl(attempt);
    ids.forEach((id) => this.host.enqueueRead(attempt, id));
  }

  private startSourceFinalRead(
    attempt: ConnectionAttempt,
    ids: readonly string[],
  ) {
    attempt.candidateSourceInitialCheckpointCaughtUp = false;
    attempt.candidateSourceFinalControlSeen = true;
    attempt.candidateSourceFinalControlEpoch = attempt.heartbeatEpoch;
    attempt.candidateSourceFinalControlSequence = attempt.heartbeatSeq;
    attempt.candidateSourceFinalTarget = attempt.candidateSourceTarget ?? '0';
    attempt.candidateSourceFinalPending = new Set(ids);
    attempt.candidateSourceFinalComplete = ids.length === 0;
    attempt.candidateSourceHealthy = false;
    ids.forEach((id) => this.host.enqueueRead(attempt, id));
  }

  private clearSourceFinalControl(attempt: ConnectionAttempt) {
    attempt.candidateSourceFinalControlSeen = false;
    attempt.candidateSourceFinalControlEpoch = undefined;
    attempt.candidateSourceFinalControlSequence = undefined;
    attempt.candidateSourceFinalTarget = undefined;
    attempt.candidateSourceFinalPending.clear();
    attempt.candidateSourceFinalComplete = false;
    attempt.candidateSourceHealthy = false;
  }

  private sourceScopeIds(attempt: ConnectionAttempt) {
    return this.acceptedScopeIds(attempt, [
      ...this.host.recoveryScopes().keys(),
    ]);
  }

  private acceptedScopeIds(attempt: ConnectionAttempt, ids: readonly string[]) {
    return ids.filter(
      (id) => attempt.accepted.has(id) && this.host.recoveryScopes().has(id),
    );
  }

  private resyncCandidate(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    observation: CandidateHeartbeatObservation,
  ) {
    const target = maximumCounter(
      attempt.heartbeatDelivery,
      attempt.receivedDelivery,
    );
    const covered = maximumCounter(
      attempt.receivedDelivery,
      attempt.reconciledDelivery,
    );
    if (
      observation.epochChanged ||
      observation.sequenceGap ||
      (observation.deliveryAdvanced &&
        isNewerCounter(attempt.heartbeatDelivery, covered))
    ) {
      const ids = this.sourceScopeIds(attempt);
      this.trackCandidateRecovery(attempt, ids, target);
      ids.forEach((id) => this.host.enqueueRead(attempt, id));
      this.requestCandidateResync(attempt, control.subscription_id);
    }
  }

  private ackHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ) {
    attempt.connection.ack({
      subscription_id: control.subscription_id,
      delivery_seq: attempt.receivedDelivery,
      publisher_epoch: attempt.heartbeatEpoch ?? control.publisher_epoch,
      heartbeat_seq: attempt.heartbeatSeq ?? control.heartbeat_seq,
    });
  }

  private ackState(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    deliverySeq: string,
  ): Readonly<{ newer: boolean; gap: boolean }> {
    const previous = attempt.receivedDelivery;
    const newer = BigInt(deliverySeq) > BigInt(previous);
    attempt.connection.ack({
      subscription_id: subscriptionId,
      delivery_seq: maximumCounter(previous, deliverySeq),
    });
    attempt.receivedDelivery = maximumCounter(
      attempt.receivedDelivery,
      deliverySeq,
    );
    return {
      newer,
      gap: newer && BigInt(deliverySeq) > BigInt(previous) + 1n,
    };
  }
}
