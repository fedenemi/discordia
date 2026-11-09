import { hasNewNotificationMention } from './notificationMentions';
import { hasNewNotificationActivity } from './notificationMutes';
import {
  unreadError,
  unreadErrorMessage,
  type ServerUnreadSnapshot,
} from './unread';
import type {
  ActiveRead,
  ConnectionAttempt,
  ReadJob,
  ScopeEntry,
} from './notificationSession.internal';
import { NotificationSessionRecovery } from './notificationSessionRecovery';

type ReadResultsHost = Readonly<{
  scopes: () => Map<string, ScopeEntry>;
  replacement: () => ConnectionAttempt | undefined;
  activeReady: () => boolean;
  error: () => string;
  setError: (message: string) => void;
  enqueue: (scope: ScopeEntry, job: ReadJob) => void;
  closeAttempt: (attempt: ConnectionAttempt) => void;
  clearReplacement: (attempt: ConnectionAttempt) => void;
  finishReplacement: (attempt: ConnectionAttempt) => void;
  noteCandidateSnapshot: (
    attempt: ConnectionAttempt,
    scopeId: string,
    target: string,
    rerunScheduled: boolean,
  ) => void;
  denyScopes: (ids: readonly string[]) => void;
  recovery: NotificationSessionRecovery;
  publish: () => void;
  onActivity?: (kind: 'activity' | 'mention') => void;
}>;

/** Applies snapshot results to active and candidate session state. */
export class NotificationSessionReadResults {
  constructor(private readonly host: ReadResultsHost) {}

  onStarted(scope: ScopeEntry, job: ReadJob) {
    if (job.kind === 'replacement') return;
    scope.health =
      job.kind === 'fallback'
        ? 'stale'
        : scope.snapshot
          ? 'recovering'
          : 'loading';
    this.host.publish();
  }

  onSuccess(read: ActiveRead, snapshot: ServerUnreadSnapshot) {
    if (read.job.kind === 'replacement')
      this.finishCandidateRead(read, snapshot);
    else this.finishActiveRead(read, snapshot);
  }

  onFailure(read: ActiveRead, failure: unknown) {
    if (read.job.kind === 'replacement') return this.failCandidateRead(read);
    const code = unreadError(failure).code;
    if (code === 'unavailable' || code === 'session_expired') {
      this.handleUnavailableRead(read, failure, code);
      return false;
    }
    if (this.canRetry(read)) return true;
    read.entry.health = read.entry.snapshot ? 'stale' : 'error';
    this.host.setError(unreadErrorMessage(failure));
    this.host.recovery.complete(read.job, false, read.entry.id);
    return false;
  }

  private canRetry(read: ActiveRead) {
    return (
      read.job.remainingRetries > 0 &&
      this.host.scopes().get(read.entry.id) === read.entry &&
      read.job.kind !== 'fallback' &&
      read.job.kind !== 'recovery' &&
      read.job.kind !== 'replacement'
    );
  }

  private finishCandidateRead(
    read: ActiveRead,
    snapshot: ServerUnreadSnapshot,
  ) {
    const attempt = this.host.replacement();
    if (!attempt || attempt.id !== read.job.attemptId) return;
    attempt.candidateSnapshots.set(read.entry.id, snapshot);
    attempt.candidateCoverage.set(read.entry.id, read.reconcilesDelivery);
    this.updateCandidateCoverage(attempt);
    const rerunScheduled = this.scheduleDirtyCandidateRead(attempt, read.entry);
    this.host.noteCandidateSnapshot(
      attempt,
      read.entry.id,
      read.reconcilesDelivery,
      rerunScheduled,
    );
    this.host.finishReplacement(attempt);
  }

  private scheduleDirtyCandidateRead(
    attempt: ConnectionAttempt,
    scope: ScopeEntry,
  ) {
    if (!attempt.candidateDirty.delete(scope.id)) {
      attempt.candidatePending.delete(scope.id);
      return false;
    }
    attempt.candidatePending.add(scope.id);
    this.host.enqueue(scope, {
      kind: 'replacement',
      remainingRetries: 3,
      retryIndex: 0,
      attemptId: attempt.id,
    });
    return true;
  }

  private updateCandidateCoverage(attempt: ConnectionAttempt) {
    const ids = [...attempt.candidateStarted].filter((id) =>
      this.host.scopes().has(id),
    );
    if (
      ids.length === 0 ||
      ids.some((id) => !attempt.candidateCoverage.has(id))
    )
      return;
    attempt.reconciledDelivery = ids.reduce((minimum, id) => {
      const value = attempt.candidateCoverage.get(id)!;
      return BigInt(value) < BigInt(minimum) ? value : minimum;
    }, attempt.candidateCoverage.get(ids[0])!);
  }

  private finishActiveRead(read: ActiveRead, snapshot: ServerUnreadSnapshot) {
    const { entry: scope, job } = read;
    this.host.recovery.recordSnapshot(
      scope.id,
      read.reconcilesDelivery,
      read.connectionAttemptId,
    );
    if (
      job.kind === 'invalidation' &&
      this.host.activeReady() &&
      !this.host.recovery.isDegraded()
    ) {
      if (hasNewNotificationMention(scope.snapshot, snapshot))
        this.host.onActivity?.('mention');
      else if (hasNewNotificationActivity(scope.snapshot, snapshot))
        this.host.onActivity?.('activity');
    }
    scope.snapshot = snapshot;
    scope.baselineDone = job.kind !== 'fallback' || scope.baselineDone;
    if (job.kind !== 'recovery') this.setSuccessHealth(scope, job);
    if (!this.host.error() || job.kind !== 'fallback') this.host.setError('');
    this.host.recovery.complete(job, true, scope.id);
  }

  private setSuccessHealth(scope: ScopeEntry, job: ReadJob) {
    if (job.kind === 'fallback' || !this.host.activeReady())
      scope.health = 'stale';
    else if (this.host.recovery.isDegraded()) scope.health = 'recovering';
    else scope.health = 'live';
  }

  private failCandidateRead(read: ActiveRead) {
    const candidate = this.host.replacement();
    if (!candidate || candidate.id !== read.job.attemptId) return false;
    candidate.candidateFailed = true;
    this.host.closeAttempt(candidate);
    this.host.clearReplacement(candidate);
    return true;
  }

  private handleUnavailableRead(
    read: ActiveRead,
    failure: unknown,
    code: 'unavailable' | 'session_expired',
  ) {
    this.host.recovery.complete(read.job, false, read.entry.id);
    this.host.setError(unreadErrorMessage(failure));
    const denied =
      code === 'session_expired'
        ? [...this.host.scopes().keys()]
        : [read.entry.id];
    this.host.denyScopes(denied);
  }
}
