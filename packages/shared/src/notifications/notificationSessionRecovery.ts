import type { UnreadLiveControl } from './unreadLive';
import type {
  ConnectionAttempt,
  ReadJob,
  RecoveryKind,
  RecoveryPass,
  ScopeEntry,
} from './notificationSession.internal';
import { isNewerCounter, maximumCounter } from './notificationSession.internal';

type RecoveryHost = Readonly<{
  scopes: () => Map<string, ScopeEntry>;
  active: () => ConnectionAttempt | undefined;
  enqueue: (scope: ScopeEntry, job: ReadJob) => void;
  publish: () => void;
}>;

type HeartbeatObservation = Readonly<{
  accepted: boolean;
  statusChanged: boolean;
  checkpointAdvanced: boolean;
  epochChanged: boolean;
  sequenceGap: boolean;
  target: string;
  advertisedGap: boolean;
}>;

type DeferredRecovery = Readonly<{
  ids: readonly string[];
  kind: RecoveryKind;
  target: string;
  attempt: ConnectionAttempt;
  force: boolean;
}>;

/**
 * Tracks actual receipts separately from publisher watermarks and snapshot coverage.
 * Only a successful pass over every represented scope advances the global reconciled
 * watermark. A source incident also needs a later source recovery control, a complete
 * snapshot barrier at that control's target, and a newer healthy checkpoint before it
 * can clear; heartbeat status alone never certifies snapshot reconciliation.
 */
export class NotificationSessionRecovery {
  private lastReceivedDelivery = '0';
  private advertisedDelivery = '0';
  private reconciledDelivery = '0';
  private requiredRecoveryTarget = '0';
  private failedRecoveryTarget = '0';
  private forcedRecoveryPending = false;
  private heartbeatSilent = false;
  private sourceIncident = false;
  private sourceHealthy = false;
  private sourceTarget = '0';
  private sourceCoveredTarget = '0';
  private sourceInitialComplete = false;
  private sourceFinalRequired = false;
  private sourceFinalControlSeen = false;
  private sourceFinalControlEpoch?: string;
  private sourceFinalControlSequence?: string;
  private sourceFinalComplete = false;
  private readonly snapshotCoverage = new Map<string, string>();
  private pass?: RecoveryPass;
  private deferred?: DeferredRecovery;
  private sequence = 0;
  private readonly receivedByScope = new Map<string, string>();

  constructor(private readonly host: RecoveryHost) {}

  reset() {
    this.lastReceivedDelivery = '0';
    this.advertisedDelivery = '0';
    this.reconciledDelivery = '0';
    this.requiredRecoveryTarget = '0';
    this.failedRecoveryTarget = '0';
    this.forcedRecoveryPending = false;
    this.heartbeatSilent = false;
    this.sourceIncident = false;
    this.sourceHealthy = false;
    this.sourceTarget = '0';
    this.sourceCoveredTarget = '0';
    this.sourceInitialComplete = false;
    this.sourceFinalRequired = false;
    this.sourceFinalControlSeen = false;
    this.sourceFinalControlEpoch = undefined;
    this.sourceFinalControlSequence = undefined;
    this.sourceFinalComplete = false;
    this.pass = undefined;
    this.deferred = undefined;
    this.receivedByScope.clear();
    this.snapshotCoverage.clear();
  }

  resetForAttempt(
    attempt: ConnectionAttempt,
    candidateCoverage?: ReadonlyMap<string, string>,
  ) {
    this.reset();
    this.lastReceivedDelivery = attempt.receivedDelivery;
    this.advertisedDelivery = attempt.heartbeatDelivery;
    candidateCoverage?.forEach((target, id) =>
      this.recordSnapshot(id, target, attempt.id),
    );
  }

  /**
   * Promotes snapshots and source-barrier evidence from the replacement's counter
   * space. Old delivery targets and reads are retired with their owning socket.
   */
  promoteReplacement(
    attempt: ConnectionAttempt,
    candidateCoverage: ReadonlyMap<string, string>,
  ) {
    const carrySourceIncident = this.sourceIncident;
    this.resetReplacementCoverage(attempt, candidateCoverage);
    this.mergeReplacementIncident(attempt, carrySourceIncident);
    this.resumeSourceBarrier(attempt);
    this.finishSourceIncidentIfCovered();
  }

  private resetReplacementCoverage(
    attempt: ConnectionAttempt,
    candidateCoverage: ReadonlyMap<string, string>,
  ) {
    this.pass = undefined;
    this.deferred = undefined;
    this.heartbeatSilent = false;
    this.lastReceivedDelivery = attempt.receivedDelivery;
    this.advertisedDelivery = attempt.heartbeatDelivery;
    // Delivery counters, failed passes, and dedupe receipts belong to one
    // subscription. Fresh replacement snapshots supersede its old pass in the new
    // counter domain; later gaps are measured from this connection's zero baseline.
    this.requiredRecoveryTarget = '0';
    this.failedRecoveryTarget = '0';
    this.forcedRecoveryPending = false;
    this.receivedByScope.clear();
    this.sourceIncident = false;
    this.sourceHealthy = false;
    this.sourceTarget = '0';
    this.sourceInitialComplete = false;
    this.sourceFinalRequired = false;
    this.clearFinalSourceControl();
    this.snapshotCoverage.clear();
    candidateCoverage.forEach((target, id) => {
      if (this.host.scopes().has(id)) this.snapshotCoverage.set(id, target);
    });
    this.reconciledDelivery = '0';
    this.refreshCoverage();
    this.sourceCoveredTarget = this.reconciledDelivery;
  }

  private mergeReplacementIncident(
    attempt: ConnectionAttempt,
    carrySourceIncident: boolean,
  ) {
    if (!carrySourceIncident && attempt.candidateSourceTarget === undefined)
      return;
    const replacementTarget = maximumCounter(
      attempt.receivedDelivery,
      attempt.heartbeatDelivery,
    );
    this.sourceIncident = true;
    this.sourceTarget = maximumCounter(
      replacementTarget,
      attempt.candidateSourceTarget ?? '0',
    );
    this.sourceCoveredTarget = this.reconciledDelivery;
    this.sourceInitialComplete =
      attempt.candidateSourceTarget === undefined
        ? !isNewerCounter(this.sourceTarget, this.sourceCoveredTarget)
        : attempt.candidateSourceInitialComplete &&
          !isNewerCounter(this.sourceTarget, this.sourceCoveredTarget);
    this.sourceFinalRequired = true;
    this.sourceFinalControlSeen = attempt.candidateSourceFinalControlSeen;
    this.sourceFinalControlEpoch = attempt.candidateSourceFinalControlEpoch;
    this.sourceFinalControlSequence =
      attempt.candidateSourceFinalControlSequence;
    this.sourceFinalComplete =
      attempt.candidateSourceFinalComplete &&
      !isNewerCounter(this.sourceTarget, this.sourceCoveredTarget);
    this.sourceHealthy =
      attempt.candidateSourceHealthy &&
      !isNewerCounter(this.sourceTarget, attempt.heartbeatDelivery);
  }

  private resumeSourceBarrier(attempt: ConnectionAttempt) {
    if (this.sourceIncident && !this.sourceInitialComplete) {
      this.start(
        [...this.host.scopes().keys()],
        'source_initial',
        this.sourceTarget,
        attempt,
        true,
      );
    } else if (
      this.sourceIncident &&
      this.sourceFinalControlSeen &&
      !this.sourceFinalComplete
    ) {
      this.start(
        [...this.host.scopes().keys()],
        'source_final',
        this.sourceTarget,
        attempt,
        true,
      );
    } else this.resumeDeliveryBarrier(attempt);
  }

  private resumeDeliveryBarrier(attempt: ConnectionAttempt) {
    if (
      !this.forcedRecoveryPending &&
      !isNewerCounter(this.requiredRecoveryTarget, this.reconciledDelivery)
    )
      return;
    this.start(
      [...this.host.scopes().keys()],
      'delivery_gap',
      maximumCounter(this.requiredRecoveryTarget, this.advertisedDelivery),
      attempt,
      true,
    );
  }

  onScopesChanged() {
    if (this.host.scopes().size === 0) {
      this.requiredRecoveryTarget = '0';
      this.failedRecoveryTarget = '0';
      this.forcedRecoveryPending = false;
      return;
    }
    this.refreshCoverage();
  }

  snapshotTarget(scope: ScopeEntry, job: ReadJob) {
    if (job.pass) return job.pass.target;
    return maximumCounter(
      scope.receivedSeq,
      maximumCounter(this.advertisedDelivery, this.requiredRecoveryTarget),
    );
  }

  recordSnapshot(scopeId: string, target: string, attemptId?: number) {
    if (attemptId !== this.host.active()?.id) return;
    if (!this.host.scopes().has(scopeId)) return;
    const previous = this.snapshotCoverage.get(scopeId) ?? '0';
    this.snapshotCoverage.set(scopeId, maximumCounter(previous, target));
    this.refreshCoverage();
  }

  /** A state-control receipt is ACKed with its actual sequence before any HTTP work. */
  recordStateReceipt(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    deliverySeq: string,
  ) {
    const previous = this.lastReceivedDelivery;
    attempt.connection.ack({
      subscription_id: subscriptionId,
      delivery_seq: deliverySeq,
    });
    attempt.receivedDelivery = maximumCounter(
      attempt.receivedDelivery,
      deliverySeq,
    );
    this.lastReceivedDelivery = maximumCounter(
      this.lastReceivedDelivery,
      deliverySeq,
    );
    return BigInt(deliverySeq) > BigInt(previous) + 1n;
  }

  isNewScopeReceipt(serverId: string, deliverySeq: string) {
    const previous = this.receivedByScope.get(serverId) ?? '0';
    if (!isNewerCounter(deliverySeq, previous)) return false;
    this.receivedByScope.set(serverId, deliverySeq);
    return true;
  }

  startGap(
    ids: readonly string[],
    target: string,
    attempt: ConnectionAttempt,
    force = false,
  ) {
    this.requiredRecoveryTarget = maximumCounter(
      this.requiredRecoveryTarget,
      target,
    );
    this.forcedRecoveryPending ||= force;
    this.start(ids, 'delivery_gap', target, attempt, force);
  }

  startScopedRecovery(
    ids: readonly string[],
    target: string,
    attempt: ConnectionAttempt,
  ) {
    const scopes = this.host.scopes();
    const coversAll =
      ids.length > 0 && [...scopes.keys()].every((id) => ids.includes(id));
    if (coversAll)
      this.requiredRecoveryTarget = maximumCounter(
        this.requiredRecoveryTarget,
        target,
      );
    this.start(ids, 'recovery', target, attempt, true);
  }

  noteSourceGap(
    ids: readonly string[],
    target: string,
    attempt: ConnectionAttempt,
  ) {
    const first = !this.sourceIncident;
    this.sourceIncident = true;
    this.sourceHealthy = false;
    this.sourceTarget = maximumCounter(this.sourceTarget, target);
    if (first) {
      this.sourceInitialComplete = false;
      this.sourceFinalRequired = true;
      this.clearFinalSourceControl();
      this.start(ids, 'source_initial', this.sourceTarget, attempt, true);
    } else {
      this.sourceFinalRequired = true;
      this.sourceFinalControlSeen = true;
      this.sourceFinalControlEpoch = attempt.heartbeatEpoch;
      this.sourceFinalControlSequence = attempt.heartbeatSeq;
      this.sourceFinalComplete = false;
      if (this.sourceInitialComplete) {
        this.start(ids, 'source_final', this.sourceTarget, attempt, true);
      } else {
        this.start(ids, 'source_initial', this.sourceTarget, attempt, true);
      }
    }
    this.markSourceScopesRecovering();
    this.host.publish();
  }

  handleHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    armHeartbeat: () => void,
  ) {
    const observation = this.observeHeartbeat(attempt, control);
    if (!observation.accepted) return;
    this.advertisedDelivery = maximumCounter(
      this.advertisedDelivery,
      attempt.heartbeatDelivery,
    );
    this.heartbeatSilent = false;
    armHeartbeat();

    if (!control.healthy) {
      this.noteUnhealthyHeartbeat(
        observation.target,
        attempt,
        observation.statusChanged,
        observation.checkpointAdvanced,
      );
    } else {
      this.reconcileHealthyHeartbeat(attempt, control, observation);
    }
    this.host.publish();
  }

  private observeHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ): HeartbeatObservation {
    const checkpoint = this.classifyHeartbeatCheckpoint(attempt, control);
    if (!checkpoint.accepted) {
      return {
        ...checkpoint,
        target: this.lastReceivedDelivery,
        advertisedGap: false,
      };
    }
    this.recordHeartbeat(
      attempt,
      control,
      checkpoint.checkpointAdvanced,
      checkpoint.statusChanged,
    );
    const target = maximumCounter(
      attempt.heartbeatDelivery,
      this.lastReceivedDelivery,
    );
    const advertisedGap = isNewerCounter(
      attempt.heartbeatDelivery,
      maximumCounter(this.lastReceivedDelivery, this.reconciledDelivery),
    );
    return {
      ...checkpoint,
      target,
      advertisedGap,
    };
  }

  private classifyHeartbeatCheckpoint(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ) {
    const previousEpoch = attempt.heartbeatEpoch;
    const previousSequence = attempt.heartbeatSeq;
    const first = previousEpoch === undefined || previousSequence === undefined;
    const epochChanged = !first && previousEpoch !== control.publisher_epoch;
    const stale =
      !first &&
      !epochChanged &&
      BigInt(control.heartbeat_seq) < BigInt(previousSequence!);
    return {
      accepted: !stale,
      statusChanged: !stale && attempt.heartbeatHealthy !== control.healthy,
      checkpointAdvanced:
        !stale &&
        (first ||
          epochChanged ||
          BigInt(control.heartbeat_seq) > BigInt(previousSequence!)),
      epochChanged: !stale && epochChanged,
      sequenceGap:
        !stale &&
        !first &&
        !epochChanged &&
        BigInt(control.heartbeat_seq) > BigInt(previousSequence!) + 1n,
    };
  }

  private reconcileHealthyHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    observation: HeartbeatObservation,
  ) {
    this.noteHealthyHeartbeat(attempt.heartbeatDelivery, attempt, observation);
    if (
      !this.sourceIncident &&
      (observation.advertisedGap ||
        observation.epochChanged ||
        observation.sequenceGap)
    ) {
      const forcedCheckpointRecovery =
        observation.epochChanged || observation.sequenceGap;
      if (
        forcedCheckpointRecovery ||
        !this.hasPendingDeliveryRecovery(attempt, observation.target)
      )
        attempt.connection.resync({
          subscription_id: control.subscription_id,
          all: true,
        });
      this.startGap(
        [...this.host.scopes().keys()],
        observation.target,
        attempt,
        forcedCheckpointRecovery,
      );
    }
    if (!this.isDegraded()) this.markAllSnapshotsLive();
  }

  private hasPendingDeliveryRecovery(
    attempt: ConnectionAttempt,
    target: string,
  ) {
    const pass = this.pass;
    if (
      pass?.kind === 'delivery_gap' &&
      pass.attemptId === attempt.id &&
      !isNewerCounter(target, pass.target)
    )
      return true;
    const deferred = this.deferred;
    return (
      deferred?.kind === 'delivery_gap' &&
      deferred.attempt.id === attempt.id &&
      !isNewerCounter(target, deferred.target)
    );
  }

  onSilence(attempt: ConnectionAttempt) {
    if (attempt !== this.host.active()) return;
    this.heartbeatSilent = true;
    const ids = [...this.host.scopes().keys()];
    for (const scope of this.host.scopes().values()) {
      if (scope.snapshot) scope.health = 'recovering';
    }
    this.startGap(ids, this.lastReceivedDelivery, attempt, true);
    this.host.publish();
  }

  complete(job: ReadJob, success: boolean, scopeId: string) {
    const pass = job.pass;
    if (!pass || this.pass !== pass) return;
    if (!success) pass.failed = true;
    pass.pending.delete(scopeId);
    if (pass.pending.size === 0) this.finish(pass);
  }

  removeScopes(ids: readonly string[]) {
    ids.forEach((id) => this.snapshotCoverage.delete(id));
    this.refreshCoverage();
    if (!this.pass) return;
    ids.forEach((id) => this.pass?.pending.delete(id));
    if (this.pass.pending.size === 0) this.finish(this.pass);
  }

  suppressScopes(ids: readonly string[]) {
    ids.forEach((id) => this.snapshotCoverage.delete(id));
    if (this.pass) {
      const blocked = ids.some((id) => this.pass?.pending.has(id));
      if (blocked) this.pass.failed = true;
      ids.forEach((id) => this.pass?.pending.delete(id));
      if (this.pass.pending.size === 0) this.finish(this.pass);
    }
    this.onScopesChanged();
  }

  retry(attempt: ConnectionAttempt) {
    this.failedRecoveryTarget = '0';
    const ids = [...this.host.scopes().keys()];
    const target = maximumCounter(
      this.requiredRecoveryTarget,
      maximumCounter(this.lastReceivedDelivery, this.advertisedDelivery),
    );
    if (this.sourceIncident) {
      if (this.sourceInitialComplete && this.sourceFinalControlSeen) {
        this.sourceFinalComplete = false;
        this.start(ids, 'source_final', this.sourceTarget, attempt, true);
      } else {
        this.start(ids, 'source_initial', this.sourceTarget, attempt, true);
      }
    } else {
      this.forcedRecoveryPending = true;
      this.startGap(ids, target, attempt, true);
    }
  }

  isDegraded() {
    return (
      this.heartbeatSilent ||
      this.sourceIncident ||
      this.forcedRecoveryPending ||
      isNewerCounter(this.requiredRecoveryTarget, this.reconciledDelivery)
    );
  }

  private recordHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    checkpointAdvanced: boolean,
    statusChanged: boolean,
  ) {
    const deliveryAdvanced = isNewerCounter(
      control.delivery_seq,
      attempt.heartbeatDelivery,
    );
    if (checkpointAdvanced) {
      attempt.heartbeatEpoch = control.publisher_epoch;
      attempt.heartbeatSeq = control.heartbeat_seq;
    }
    if (checkpointAdvanced || deliveryAdvanced)
      attempt.heartbeatDelivery = maximumCounter(
        attempt.heartbeatDelivery,
        control.delivery_seq,
      );
    if (checkpointAdvanced || statusChanged)
      attempt.heartbeatHealthy = control.healthy;
    attempt.connection.ack({
      subscription_id: control.subscription_id,
      delivery_seq: attempt.receivedDelivery,
      publisher_epoch: attempt.heartbeatEpoch ?? control.publisher_epoch,
      heartbeat_seq: attempt.heartbeatSeq ?? control.heartbeat_seq,
    });
  }

  private noteUnhealthyHeartbeat(
    target: string,
    attempt: ConnectionAttempt,
    statusChanged: boolean,
    checkpointAdvanced: boolean,
  ) {
    const first = !this.sourceIncident;
    const advanced = isNewerCounter(target, this.sourceTarget);
    if (first || advanced) this.startUnhealthySourceRead(target, attempt);
    else if (
      (statusChanged || checkpointAdvanced) &&
      this.sourceFinalControlSeen
    )
      this.clearFinalSourceControl();
    this.sourceHealthy = false;
    this.markSourceScopesRecovering();
    this.host.publish();
  }

  private startUnhealthySourceRead(target: string, attempt: ConnectionAttempt) {
    this.sourceIncident = true;
    this.sourceTarget = target;
    this.sourceInitialComplete = false;
    this.sourceFinalRequired = true;
    this.clearFinalSourceControl();
    this.start(
      [...this.host.scopes().keys()],
      'source_initial',
      target,
      attempt,
      true,
    );
  }

  private clearFinalSourceControl() {
    this.sourceFinalControlSeen = false;
    this.sourceFinalControlEpoch = undefined;
    this.sourceFinalControlSequence = undefined;
    this.sourceFinalComplete = false;
  }

  private markSourceScopesRecovering() {
    for (const scope of this.host.scopes().values()) {
      if (scope.snapshot) scope.health = 'recovering';
    }
  }

  private noteHealthyHeartbeat(
    target: string,
    attempt: ConnectionAttempt,
    observation: HeartbeatObservation,
  ) {
    if (!this.sourceIncident) return;
    if (isNewerCounter(target, this.sourceTarget)) {
      this.sourceTarget = target;
      this.sourceFinalRequired = true;
      this.sourceFinalControlSeen = false;
      this.sourceFinalControlEpoch = undefined;
      this.sourceFinalControlSequence = undefined;
      this.sourceFinalComplete = false;
    }
    const afterFinalControl =
      !this.sourceFinalControlSeen ||
      this.sourceFinalControlSequence === undefined ||
      this.sourceFinalControlEpoch !== attempt.heartbeatEpoch ||
      (observation.checkpointAdvanced &&
        BigInt(attempt.heartbeatSeq ?? '0') >
          BigInt(this.sourceFinalControlSequence));
    this.sourceHealthy =
      afterFinalControl && !isNewerCounter(this.sourceTarget, target);
    this.finishSourceIncidentIfCovered();
  }

  private start(
    ids: readonly string[],
    kind: RecoveryKind,
    target: string,
    attempt: ConnectionAttempt,
    force: boolean,
  ) {
    if (attempt !== this.host.active()) return;
    if (this.pass) {
      if (
        [...ids].every((id) => this.pass?.ids.has(id)) &&
        !isNewerCounter(target, this.pass.target)
      )
        return;
      this.defer(ids, kind, target, attempt, force);
      return;
    }
    const settledTarget = maximumCounter(
      this.failedRecoveryTarget,
      this.reconciledDelivery,
    );
    if (!force && !isNewerCounter(target, settledTarget)) return;
    this.beginPass(ids, kind, target, attempt);
  }

  private defer(
    ids: readonly string[],
    kind: RecoveryKind,
    target: string,
    attempt: ConnectionAttempt,
    force: boolean,
  ) {
    const previous = this.deferred;
    if (!previous || isNewerCounter(target, previous.target)) {
      this.deferred = { ids: [...ids], kind, target, attempt, force };
      return;
    }
    this.deferred = {
      ...previous,
      ids: [...new Set([...previous.ids, ...ids])],
      force: previous.force || force,
    };
  }

  private beginPass(
    ids: readonly string[],
    kind: RecoveryKind,
    target: string,
    attempt: ConnectionAttempt,
  ) {
    const scopes = this.host.scopes();
    const selected = new Set([...new Set(ids)].filter((id) => scopes.has(id)));
    const coversAll =
      selected.size > 0 && [...scopes.keys()].every((id) => selected.has(id));
    const pass: RecoveryPass = {
      id: ++this.sequence,
      kind,
      target,
      attemptId: attempt.id,
      ids: selected,
      pending: new Set(selected),
      failed: false,
      reconcilesGlobal: coversAll,
    };
    this.pass = pass;
    for (const id of selected) {
      const scope = scopes.get(id)!;
      scope.health = 'recovering';
      this.host.enqueue(scope, {
        kind: 'recovery',
        remainingRetries: 0,
        retryIndex: 0,
        pass,
        attemptId: attempt.id,
      });
    }
    if (pass.pending.size === 0) this.finish(pass);
  }

  private finish(pass: RecoveryPass) {
    if (this.pass !== pass) return;
    this.pass = undefined;
    if (pass.failed) {
      this.failedRecoveryTarget = maximumCounter(
        this.failedRecoveryTarget,
        pass.target,
      );
      for (const id of pass.ids) {
        const scope = this.host.scopes().get(id);
        if (scope) scope.health = scope.snapshot ? 'stale' : 'error';
      }
    } else {
      this.failedRecoveryTarget = '0';
      if (pass.kind === 'delivery_gap') this.forcedRecoveryPending = false;
      if (
        pass.reconcilesGlobal &&
        [...this.host.scopes().keys()].every((id) => pass.ids.has(id))
      ) {
        this.refreshCoverage();
        if (
          !isNewerCounter(this.requiredRecoveryTarget, this.reconciledDelivery)
        )
          this.forcedRecoveryPending = false;
      }
      this.finishSuccessfulSourcePass(pass);
      if (!this.isDegraded()) this.markPassScopesLive(pass);
    }
    const deferred = this.deferred;
    this.deferred = undefined;
    if (
      deferred &&
      (deferred.force || isNewerCounter(deferred.target, pass.target))
    ) {
      this.start(
        deferred.ids,
        deferred.kind,
        deferred.target,
        deferred.attempt,
        deferred.force,
      );
    }
    this.host.publish();
  }

  private finishSuccessfulSourcePass(pass: RecoveryPass) {
    if (pass.kind === 'source_initial' || pass.kind === 'source_final') {
      this.sourceCoveredTarget = maximumCounter(
        this.sourceCoveredTarget,
        pass.target,
      );
    }
    if (pass.kind === 'source_initial') {
      this.sourceInitialComplete = !isNewerCounter(
        this.sourceTarget,
        this.sourceCoveredTarget,
      );
      if (this.sourceInitialComplete && this.sourceFinalControlSeen) {
        const attempt = this.host.active();
        if (attempt)
          this.start(
            [...this.host.scopes().keys()],
            'source_final',
            this.sourceTarget,
            attempt,
            true,
          );
      }
    }
    if (pass.kind === 'source_final')
      this.sourceFinalComplete = !isNewerCounter(
        this.sourceTarget,
        this.sourceCoveredTarget,
      );
    this.finishSourceIncidentIfCovered();
  }

  private finishSourceIncidentIfCovered() {
    if (
      !this.sourceIncident ||
      !this.sourceHealthy ||
      !this.sourceInitialComplete ||
      !this.sourceFinalRequired ||
      !this.sourceFinalControlSeen ||
      !this.sourceFinalComplete ||
      isNewerCounter(this.sourceTarget, this.sourceCoveredTarget) ||
      isNewerCounter(this.sourceTarget, this.advertisedDelivery)
    )
      return;
    this.sourceIncident = false;
    this.sourceFinalRequired = false;
    this.sourceFinalControlSeen = false;
    this.sourceFinalControlEpoch = undefined;
    this.sourceFinalControlSequence = undefined;
    this.sourceFinalComplete = false;
    for (const scope of this.host.scopes().values()) {
      if (scope.snapshot) scope.health = 'live';
    }
  }

  private markPassScopesLive(pass: RecoveryPass) {
    for (const id of pass.ids) {
      const scope = this.host.scopes().get(id);
      if (scope?.snapshot) scope.health = 'live';
    }
  }

  private markAllSnapshotsLive() {
    for (const scope of this.host.scopes().values()) {
      if (scope.snapshot && scope.health === 'recovering')
        scope.health = 'live';
    }
  }

  private refreshCoverage() {
    const scopes = [...this.host.scopes().keys()];
    if (scopes.length === 0) return;
    this.reconciledDelivery = scopes.reduce(
      (minimum, id) => {
        const covered = this.snapshotCoverage.get(id) ?? '0';
        return BigInt(covered) < BigInt(minimum) ? covered : minimum;
      },
      this.snapshotCoverage.get(scopes[0]) ?? '0',
    );
  }
}
