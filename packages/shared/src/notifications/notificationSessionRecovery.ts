import type { UnreadLiveControl } from './unreadLive';
import type {
  ConnectionAttempt,
  DeferredRecovery,
  ReadJob,
  RecoveryHeartbeatObservation,
  RecoveryHost,
  RecoveryKind,
  RecoveryPass,
  ScopeEntry,
  SourceGapReceipt,
} from './notificationSession.internal';
import { isNewerCounter, maximumCounter } from './notificationSession.internal';

/** Separates receipts, watermarks, and snapshot coverage; source_gap alone is not interval evidence. */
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
  private sourceInitialTarget = '0';
  private sourceInitialComplete = false;
  private sourceInitialFailed = false;
  private sourceInitialControlSeen = false;
  private sourceFinalControlSeen = false;
  private sourceFinalControlEpoch?: string;
  private sourceFinalControlSequence?: string;
  private sourceFinalComplete = false;
  private sourceGapReceipt?: SourceGapReceipt;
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
    this.sourceInitialTarget = '0';
    this.sourceInitialComplete = false;
    this.sourceInitialFailed = false;
    this.sourceInitialControlSeen = false;
    this.clearFinalSourceControl();
    this.sourceGapReceipt = undefined;
    this.host.resetRecoveryControlBarrier();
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

  /** Carries source evidence into the candidate counter space before old delivery state retires. */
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
    attempt.recoveryRequestPending = false;
    this.lastReceivedDelivery = attempt.receivedDelivery;
    this.advertisedDelivery = attempt.heartbeatDelivery;
    // Receipts and delivery targets belong to one subscription; replacement snapshots establish its new baseline.
    this.requiredRecoveryTarget = '0';
    this.failedRecoveryTarget = '0';
    this.forcedRecoveryPending = false;
    this.receivedByScope.clear();
    this.sourceIncident = false;
    this.sourceHealthy = false;
    this.sourceTarget = '0';
    this.sourceInitialTarget = '0';
    this.sourceInitialComplete = false;
    this.sourceInitialFailed = false;
    this.sourceInitialControlSeen = false;
    this.sourceGapReceipt = undefined;
    this.clearFinalSourceControl();
    this.host.resetRecoveryControlBarrier();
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
    this.sourceFinalControlSeen = attempt.candidateSourceFinalControlSeen;
    this.sourceFinalControlEpoch = attempt.candidateSourceFinalControlEpoch;
    this.sourceFinalControlSequence =
      attempt.candidateSourceFinalControlSequence;
    this.sourceFinalComplete =
      attempt.candidateSourceFinalComplete &&
      !isNewerCounter(this.sourceTarget, this.sourceCoveredTarget);
    this.sourceInitialTarget =
      attempt.candidateSourceInitialTarget ??
      attempt.candidateSourceTarget ??
      replacementTarget;
    this.sourceInitialControlSeen = attempt.candidateSourceInitialControlSeen;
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
    if (job.pass)
      return job.pass.scopeTargets?.get(scope.id) ?? job.pass.target;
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

  snapshotCovers(scopeId: string, target: string) {
    return !isNewerCounter(target, this.snapshotCoverage.get(scopeId) ?? '0');
  }

  /** ACKs the highest received sequence before HTTP work; lower controls never move it backward. */
  recordStateReceipt(
    attempt: ConnectionAttempt,
    subscriptionId: string,
    deliverySeq: string,
  ): Readonly<{ newer: boolean; gap: boolean }> {
    const previous = this.lastReceivedDelivery;
    const newer = BigInt(deliverySeq) > BigInt(previous);
    const received = maximumCounter(attempt.receivedDelivery, deliverySeq);
    attempt.connection.ack({
      subscription_id: subscriptionId,
      delivery_seq: received,
    });
    attempt.receivedDelivery = received;
    if (newer) this.lastReceivedDelivery = deliverySeq;
    const gap = newer && BigInt(deliverySeq) > BigInt(previous) + 1n;
    return { newer, gap };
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
    all: boolean,
  ) {
    const previousTarget = this.sourceTarget;
    const nextTarget = maximumCounter(previousTarget, target);
    const newerTarget = isNewerCounter(target, previousTarget);
    const finalControl =
      this.sourceHealthy ||
      (all && this.sourceInitialControlSeen && newerTarget);
    this.sourceTarget = nextTarget;
    if (finalControl) {
      this.sourceFinalControlSeen = true;
      this.sourceFinalControlEpoch = attempt.heartbeatEpoch;
      this.sourceFinalControlSequence = attempt.heartbeatSeq;
      this.sourceFinalComplete = false;
      this.sourceHealthy = false;
      if (this.sourceInitialComplete)
        this.start(ids, 'source_final', this.sourceTarget, attempt, true);
      else
        this.start(
          [...this.host.scopes().keys()],
          'source_initial',
          this.sourceTarget,
          attempt,
          true,
        );
    } else {
      this.sourceInitialControlSeen = true;
      if (newerTarget) {
        this.sourceInitialTarget = nextTarget;
        this.sourceInitialComplete = false;
        this.clearFinalSourceControl();
      }
      if (!this.sourceInitialComplete)
        this.start(
          [...this.host.scopes().keys()],
          'source_initial',
          this.sourceInitialTarget,
          attempt,
          true,
        );
    }
    this.markSourceScopesRecovering();
    this.host.publish();
  }

  hasSourceIncident() {
    return this.sourceIncident;
  }

  rememberSourceGapReceipt(
    deliverySeq: string,
    attempt: ConnectionAttempt,
    all: boolean,
  ) {
    if (!this.sourceIncident)
      this.sourceGapReceipt = { attemptId: attempt.id, deliverySeq, all };
  }

  handleHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    armHeartbeat: () => void,
  ): boolean {
    const observation = this.observeHeartbeat(attempt, control);
    if (!observation.accepted) return false;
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
    return observation.checkpointAdvanced;
  }

  private observeHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
  ): RecoveryHeartbeatObservation {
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
    const first =
      attempt.heartbeatEpoch === undefined ||
      attempt.heartbeatSeq === undefined;
    const epochChanged =
      !first && attempt.heartbeatEpoch !== control.publisher_epoch;
    const sequence = BigInt(control.heartbeat_seq);
    const previous = BigInt(attempt.heartbeatSeq ?? '0');
    const accepted = first || epochChanged || sequence >= previous;
    const checkpointAdvanced =
      accepted && (first || epochChanged || sequence > previous);
    return {
      accepted,
      statusChanged: accepted && attempt.heartbeatHealthy !== control.healthy,
      checkpointAdvanced,
      epochChanged: accepted && epochChanged,
      sequenceGap:
        accepted && !first && !epochChanged && sequence > previous + 1n,
    };
  }

  private reconcileHealthyHeartbeat(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    observation: RecoveryHeartbeatObservation,
  ) {
    if (
      !this.sourceIncident &&
      observation.checkpointAdvanced &&
      this.sourceGapReceipt?.attemptId === attempt.id
    )
      this.sourceGapReceipt = undefined;
    this.noteHealthyHeartbeat(attempt.heartbeatDelivery, attempt, observation);
    this.resumeFailedInitialSource(attempt, control, observation);
    if (
      !this.sourceIncident &&
      (observation.advertisedGap ||
        observation.epochChanged ||
        observation.sequenceGap)
    ) {
      const forcedCheckpointRecovery =
        observation.epochChanged || observation.sequenceGap;
      this.startGap(
        [...this.host.scopes().keys()],
        observation.target,
        attempt,
        forcedCheckpointRecovery,
      );
      this.requestResync(attempt, control.subscription_id);
    }
    if (!this.isDegraded()) this.markSnapshotsLive();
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
    const pass = job.pass ?? this.pass;
    if (!pass || this.pass !== pass || !pass.pending.has(scopeId)) return;
    if (success && this.host.scopes().get(scopeId)?.rerun) return;
    if (!success) pass.failed = true;
    else
      this.host.noteRecoveryControlSnapshot(
        scopeId,
        this.snapshotCoverage.get(scopeId) ?? '0',
      );
    pass.pending.delete(scopeId);
    if (pass.pending.size === 0) this.finish(pass);
  }

  removeScopes(ids: readonly string[]) {
    ids.forEach((id) => this.snapshotCoverage.delete(id));
    this.host.removeRecoveryControlScopes(ids);
    this.refreshCoverage();
    if (!this.pass) return;
    ids.forEach((id) => this.pass?.pending.delete(id));
    if (this.pass.pending.size === 0) this.finish(this.pass);
  }

  suppressScopes(ids: readonly string[]) {
    ids.forEach((id) => this.snapshotCoverage.delete(id));
    this.host.removeRecoveryControlScopes(ids);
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
      this.host.hasPendingRecoveryControl() ||
      this.forcedRecoveryPending ||
      isNewerCounter(this.requiredRecoveryTarget, this.reconciledDelivery)
    );
  }

  recoveryControlBarrierChanged() {
    if (!this.isDegraded()) this.markSnapshotsLive();
    this.host.publish();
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
    if (first || statusChanged) this.startUnhealthySourceRead(target, attempt);
    else if (advanced) {
      this.sourceTarget = target;
      this.sourceInitialTarget = target;
      this.sourceInitialControlSeen = false;
      this.sourceInitialComplete = false;
      this.clearFinalSourceControl();
      this.start(
        [...this.host.scopes().keys()],
        'source_initial',
        target,
        attempt,
        true,
      );
    } else if (
      (statusChanged || checkpointAdvanced) &&
      this.sourceFinalControlSeen
    )
      this.clearFinalSourceControl();
    this.sourceHealthy = false;
    this.markSourceScopesRecovering();
    this.host.publish();
  }

  /** A fresh healthy source/readiness checkpoint authorizes a retry; a response target alone does not. */
  private resumeFailedInitialSource(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.heartbeat.v1' }>,
    observation: RecoveryHeartbeatObservation,
  ) {
    if (
      !this.sourceIncident ||
      !this.sourceInitialFailed ||
      this.sourceInitialComplete ||
      this.pass ||
      (!observation.epochChanged && !observation.statusChanged)
    )
      return;
    const target = maximumCounter(this.sourceInitialTarget, this.sourceTarget);
    this.sourceInitialTarget = target;
    this.start(
      [...this.host.scopes().keys()],
      'source_initial',
      target,
      attempt,
      true,
    );
    this.requestResync(attempt, control.subscription_id);
  }

  private requestResync(attempt: ConnectionAttempt, subscriptionId: string) {
    if (attempt.recoveryRequestPending) return;
    attempt.recoveryRequestPending = true;
    attempt.connection.resync({ subscription_id: subscriptionId, all: true });
  }

  private startUnhealthySourceRead(target: string, attempt: ConnectionAttempt) {
    const ids = [...this.host.scopes().keys()];
    const priorControl = this.sourceGapReceipt;
    const initialControlSeen =
      priorControl?.attemptId === attempt.id &&
      priorControl.all &&
      !isNewerCounter(priorControl.deliverySeq, target);
    // A prior all-source control counts only after an unhealthy checkpoint opens the incident and its snapshots cover this target.
    this.sourceIncident = true;
    this.sourceTarget = target;
    this.sourceInitialTarget = target;
    this.sourceInitialComplete = false;
    this.sourceInitialControlSeen = initialControlSeen;
    this.sourceGapReceipt = undefined;
    this.clearFinalSourceControl();
    const pass = this.pass;
    if (
      pass?.attemptId === attempt.id &&
      pass.kind !== 'source_final' &&
      ids.every((id) => pass.ids.has(id)) &&
      !isNewerCounter(target, pass.target)
    ) {
      pass.kind = 'source_initial';
      this.sourceInitialFailed = false;
      this.sourceInitialTarget = maximumCounter(target, pass.target);
      return;
    }
    if (
      initialControlSeen &&
      ids.length > 0 &&
      ids.every(
        (id) => !isNewerCounter(target, this.snapshotCoverage.get(id) ?? '0'),
      )
    ) {
      this.sourceCoveredTarget = maximumCounter(
        this.sourceCoveredTarget,
        target,
      );
      this.sourceInitialComplete = true;
      this.sourceInitialFailed = false;
      return;
    }
    this.start(ids, 'source_initial', target, attempt, true);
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
    observation: RecoveryHeartbeatObservation,
  ) {
    if (!this.sourceIncident) return;
    if (isNewerCounter(target, this.sourceTarget)) {
      this.sourceTarget = target;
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
    if (kind === 'source_initial') this.sourceInitialFailed = false;
    if (this.pass) {
      if (this.retargetRecoveryPass(ids, target, attempt, kind)) return;
      const sameCoverage =
        [...ids].every((id) => this.pass?.ids.has(id)) &&
        !isNewerCounter(target, this.pass.target);
      if (sameCoverage && kind === this.pass.kind) return;
      if (
        sameCoverage &&
        kind === 'source_initial' &&
        (this.pass.kind === 'recovery' || this.pass.kind === 'delivery_gap')
      ) {
        this.pass.kind = 'source_initial';
        return;
      }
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
    if (!previous) {
      this.deferred = { ids: [...ids], kind, target, attempt, force };
      return;
    }
    const targetChanged = isNewerCounter(target, previous.target);
    const nextKind = kind === 'source_initial' ? kind : previous.kind;
    this.deferred = {
      ...previous,
      ids: [...new Set([...previous.ids, ...ids])],
      kind: nextKind,
      target: targetChanged ? target : previous.target,
      attempt,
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
      scopeTargets: new Map([...selected].map((id) => [id, target])),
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

  private retargetRecoveryPass(
    ids: readonly string[],
    target: string,
    attempt: ConnectionAttempt,
    kind: RecoveryKind,
  ) {
    // Ordinary recovery targets can share an existing pass. Keep source initial
    // and final passes separate because each is an independent incident barrier.
    const pass = this.pass;
    if (
      !pass ||
      pass.failed ||
      pass.attemptId !== attempt.id ||
      (pass.kind !== 'recovery' && pass.kind !== 'delivery_gap') ||
      (kind !== 'recovery' && kind !== 'delivery_gap') ||
      ids.some((id) => !pass.ids.has(id))
    )
      return false;
    const scopes = this.host.scopes();
    const targets =
      pass.scopeTargets ??
      (pass.scopeTargets = new Map(
        [...pass.ids].map((id) => [id, pass.target]),
      ));
    for (const id of new Set(ids)) {
      const scope = scopes.get(id);
      if (!scope) continue;
      const previousTarget = targets.get(id) ?? pass.target;
      const targetAdvanced = isNewerCounter(target, previousTarget);
      if (!targetAdvanced) continue;
      targets.set(id, target);
      pass.target = maximumCounter(pass.target, target);
      pass.pending.add(id);
      this.host.enqueue(scope, {
        kind: 'recovery',
        remainingRetries: 0,
        retryIndex: 0,
        pass,
        attemptId: attempt.id,
      });
    }
    return true;
  }

  private finish(pass: RecoveryPass) {
    if (this.pass !== pass) return;
    this.pass = undefined;
    if (pass.failed) {
      if (pass.kind === 'source_initial') this.sourceInitialFailed = true;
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
      if (!this.isDegraded()) this.markSnapshotsLive(pass.ids);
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
        this.sourceInitialTarget,
        this.sourceCoveredTarget,
      );
      this.sourceInitialFailed = false;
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
      this.sourceFinalComplete =
        this.sourceFinalControlSeen &&
        !isNewerCounter(this.sourceTarget, this.sourceCoveredTarget);
    this.finishSourceIncidentIfCovered();
  }

  private finishSourceIncidentIfCovered() {
    if (
      !this.sourceIncident ||
      !this.sourceHealthy ||
      !this.sourceInitialComplete ||
      !this.sourceFinalControlSeen ||
      !this.sourceFinalComplete ||
      isNewerCounter(this.sourceTarget, this.sourceCoveredTarget) ||
      isNewerCounter(this.sourceTarget, this.advertisedDelivery)
    )
      return;
    this.sourceIncident = false;
    this.sourceInitialFailed = false;
    this.sourceFinalControlSeen = false;
    this.sourceFinalControlEpoch = undefined;
    this.sourceFinalControlSequence = undefined;
    this.sourceFinalComplete = false;
    this.sourceInitialTarget = '0';
    this.sourceInitialControlSeen = false;
    if (!isNewerCounter(this.requiredRecoveryTarget, this.reconciledDelivery))
      this.forcedRecoveryPending = false;
    if (!this.isDegraded())
      for (const scope of this.host.scopes().values()) {
        if (scope.snapshot) scope.health = 'live';
      }
  }

  private markSnapshotsLive(ids?: Iterable<string>) {
    const scopes = this.host.scopes();
    const selected =
      ids !== undefined
        ? [...ids].map((id) => scopes.get(id))
        : scopes.values();
    for (const scope of selected) {
      if (
        scope?.snapshot &&
        (ids !== undefined || scope.health === 'recovering')
      )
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
