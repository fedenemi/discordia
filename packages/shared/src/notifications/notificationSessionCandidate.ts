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
 * Keeps candidate-token receipts and baselines isolated from active state until
 * every desired scope has an authorized snapshot. A candidate unhealthy status is
 * carried into promotion as an incident, along with the candidate's initial and
 * final source-control ordering and any completed healthy checkpoint barrier.
 */
export class NotificationSessionCandidate {
  constructor(private readonly host: CandidateHost) {}

  scopeAccepted(attempt: ConnectionAttempt, scopeId: string) {
    if (attempt.candidateSourceTarget === undefined) return;
    attempt.candidateSourceInitialPending.add(scopeId);
    attempt.candidateSourceInitialComplete = false;
    if (attempt.candidateSourceFinalControlSeen) {
      attempt.candidateSourceFinalPending.add(scopeId);
      attempt.candidateSourceFinalComplete = false;
    }
  }

  scopeRemoved(attempt: ConnectionAttempt, scopeId: string) {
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
      this.ackState(attempt, control.subscription_id, control.delivery_seq);
      this.host.enqueueRead(attempt, control.server_id);
    } else if (control.type === 'notification.scope_revoked.v1') {
      this.ackState(attempt, control.subscription_id, control.delivery_seq);
      attempt.candidateDenied.add(control.server_id);
      this.host.denyScopes([control.server_id]);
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
    this.ackState(attempt, control.subscription_id, control.delivery_seq);
    const ids =
      control.reason === 'source_gap'
        ? this.sourceScopeIds(attempt)
        : 'all' in control
          ? this.acceptedScopeIds(attempt, [...this.host.scopes().keys()])
          : this.acceptedScopeIds(attempt, [...control.server_ids]);
    if (control.reason === 'provider_unavailable') {
      this.host.suppressScopes(ids);
      attempt.candidateFailed = true;
      this.host.closeAttempt(attempt);
      this.host.discard(attempt);
      return;
    }
    if (control.reason === 'source_gap')
      this.noteSourceControl(attempt, control.delivery_seq, ids);
    attempt.connection.resync(
      control.reason === 'source_gap' || 'all' in control
        ? { subscription_id: control.subscription_id, all: true }
        : {
            subscription_id: control.subscription_id,
            server_ids: control.server_ids,
          },
    );
    if (control.reason !== 'source_gap')
      ids.forEach((id) => this.host.enqueueRead(attempt, id));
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
    if (control.healthy)
      this.noteHealthyCheckpoint(attempt, target, observation);
    else this.noteUnhealthyCheckpoint(attempt, target, observation);
    this.resyncCandidate(attempt, control, observation);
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
    if (previous === undefined || isNewerCounter(target, previous)) {
      this.startSourceInitialRead(attempt, target);
    } else if (
      (observation.statusChanged || observation.checkpointAdvanced) &&
      attempt.candidateSourceFinalControlSeen
    ) {
      this.clearSourceFinalControl(attempt);
    }
    attempt.candidateSourceHealthy = false;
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
  ) {
    const target = maximumCounter(deliverySeq, attempt.receivedDelivery);
    attempt.candidateSourceTarget = maximumCounter(
      attempt.candidateSourceTarget ?? '0',
      target,
    );
    if (!attempt.candidateSourceInitialControlSeen) {
      attempt.candidateSourceInitialControlSeen = true;
      const initialCheckpointCaughtUp =
        attempt.candidateSourceInitialCheckpointCaughtUp;
      attempt.candidateSourceInitialCheckpointCaughtUp = false;
      if (initialCheckpointCaughtUp) this.startSourceFinalRead(attempt, ids);
      else
        this.startSourceInitialRead(
          attempt,
          attempt.candidateSourceTarget,
          ids,
        );
      return;
    }
    this.startSourceFinalRead(attempt, ids);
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
      attempt.connection.resync({
        subscription_id: control.subscription_id,
        all: true,
      });
      this.sourceScopeIds(attempt).forEach((id) =>
        this.host.enqueueRead(attempt, id),
      );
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
  ) {
    attempt.connection.ack({
      subscription_id: subscriptionId,
      delivery_seq: deliverySeq,
    });
    attempt.receivedDelivery = maximumCounter(
      attempt.receivedDelivery,
      deliverySeq,
    );
  }
}
