import type { ServerUnreadSnapshot, UnreadAdapter } from './unread';
import type {
  ActiveRead,
  ConnectionAttempt,
  ReadJob,
  ScopeEntry,
} from './notificationSession.internal';

const MAX_CONCURRENT_READS = 8;
/** A failed scope read retries after 250 ms, 1 s, then 4 s; recovery passes do not self-retry. */
const READ_RETRY_DELAYS = [250, 1_000, 4_000] as const;

type ReadHost = Readonly<{
  adapter: UnreadAdapter;
  getSessionKey: () => string;
  hasSession: () => boolean;
  isMounted: () => boolean;
  isSuspended: () => boolean;
  getActiveAttemptId: () => number | undefined;
  getScopes: () => Map<string, ScopeEntry>;
  getReplacement: () => ConnectionAttempt | undefined;
  isSuppressed: (scopeId: string) => boolean;
  snapshotTarget: (
    scope: ScopeEntry,
    job: ReadJob,
    attempt?: ConnectionAttempt,
  ) => string;
  onStarted: (scope: ScopeEntry, job: ReadJob) => void;
  onSuccess: (read: ActiveRead, snapshot: ServerUnreadSnapshot) => void;
  onFailure: (read: ActiveRead, failure: unknown) => boolean;
  publish: () => void;
}>;

/**
 * Serializes each server's snapshots and caps independent reads at eight. The
 * scheduler cancels pending work on suspension and fences every response by
 * current session, scope identity, and lifecycle; candidate reads must also still
 * belong to the active replacement attempt before they can publish.
 */
export class NotificationSessionReadScheduler {
  readonly activeReads = new Map<string, ActiveRead>();
  private readonly queue: string[] = [];

  constructor(private readonly host: ReadHost) {}

  getActiveRead(scopeId: string) {
    return this.activeReads.get(scopeId);
  }

  abortScope(scopeId: string) {
    this.activeReads.get(scopeId)?.controller.abort();
  }

  abortCandidateReads(attemptId: number) {
    for (const read of this.activeReads.values()) {
      if (read.job.kind === 'replacement' && read.job.attemptId === attemptId)
        read.controller.abort();
    }
  }

  abortAll() {
    for (const read of this.activeReads.values()) read.controller.abort();
  }

  clearForSuspension(scopes: Iterable<ScopeEntry>) {
    // Backgrounding retires in-flight reads and queued retries; resume must obtain
    // fresh snapshots instead of letting an old response restore stale indicators.
    this.queue.length = 0;
    this.abortAll();
    for (const scope of scopes) {
      scope.queuedJob = undefined;
      scope.rerun = undefined;
      scope.baselineDone = false;
    }
  }

  enqueue(scope: ScopeEntry, job: ReadJob) {
    if (this.host.isSuppressed(scope.id)) return;
    if (
      !this.host.hasSession() ||
      !this.host.isMounted() ||
      this.host.isSuspended()
    ) {
      if (this.host.isSuspended()) scope.baselineDone = false;
      return;
    }
    // Every active snapshot keeps the attempt that authorized its target, even if
    // it waits in the queue until after a token handover.
    const ownedJob =
      job.kind === 'replacement' || job.attemptId !== undefined
        ? job
        : { ...job, attemptId: this.host.getActiveAttemptId() };
    this.cancelScopeRetry(scope);
    const current = this.activeReads.get(scope.id);
    if (current?.entry === scope && current.version === scope.version) {
      if (ownedJob.kind === 'retry' || ownedJob.kind === 'fallback') return;
      scope.rerun = this.merge(scope.rerun, ownedJob);
      return;
    }
    scope.queuedJob = this.merge(scope.queuedJob, ownedJob);
    if (!this.queue.includes(scope.id)) this.queue.push(scope.id);
    this.drain();
  }

  drain() {
    while (
      !this.host.isSuspended() &&
      this.activeReads.size < MAX_CONCURRENT_READS &&
      this.queue.length
    ) {
      const index = this.queue.findIndex((id) => {
        const scope = this.host.getScopes().get(id);
        return Boolean(scope?.queuedJob && !this.activeReads.has(id));
      });
      if (index < 0) return;
      const [id] = this.queue.splice(index, 1);
      const scope = this.host.getScopes().get(id);
      if (!scope?.queuedJob) continue;
      const job = scope.queuedJob;
      scope.queuedJob = undefined;
      this.run(scope, job);
    }
  }

  private run(scope: ScopeEntry, job: ReadJob) {
    const attempt =
      job.kind === 'replacement' ? this.host.getReplacement() : undefined;
    const activeAttemptId = this.host.getActiveAttemptId();
    const connectionAttemptId =
      job.kind === 'replacement' ? attempt?.id : job.attemptId;
    if (
      !this.host.hasSession() ||
      this.host.isSuspended() ||
      (job.kind === 'replacement' && attempt?.id !== job.attemptId) ||
      (job.kind !== 'replacement' && job.attemptId !== activeAttemptId)
    )
      return;
    const controller = new AbortController();
    const read: ActiveRead = {
      entry: scope,
      version: scope.version,
      controller,
      job,
      connectionAttemptId,
      sessionKey: this.host.getSessionKey(),
      reconcilesDelivery: this.host.snapshotTarget(scope, job, attempt),
    };
    this.activeReads.set(scope.id, read);
    this.host.onStarted(scope, job);
    const request = Promise.resolve().then(() =>
      this.host.adapter.readServer(scope.id, controller.signal),
    );
    void request
      .then((snapshot) => this.resolve(read, snapshot))
      .catch((failure: unknown) => this.reject(read, failure))
      .finally(() => this.settle(read));
  }

  private resolve(read: ActiveRead, snapshot: ServerUnreadSnapshot) {
    if (!this.isCurrent(read)) return;
    this.host.onSuccess(read, snapshot);
  }

  private reject(read: ActiveRead, failure: unknown) {
    if (!this.isCurrent(read)) return;
    if (this.host.onFailure(read, failure))
      this.scheduleRetry(read.entry, read.job);
  }

  private scheduleRetry(scope: ScopeEntry, job: ReadJob) {
    const next = {
      ...job,
      remainingRetries: job.remainingRetries - 1,
      retryIndex: job.retryIndex + 1,
    };
    const delay =
      READ_RETRY_DELAYS[Math.min(job.retryIndex, READ_RETRY_DELAYS.length - 1)];
    scope.retryJob = next;
    scope.retryTimer = setTimeout(() => {
      scope.retryTimer = undefined;
      const retryJob = scope.retryJob;
      scope.retryJob = undefined;
      if (
        !this.host.isSuspended() &&
        retryJob &&
        this.host.getScopes().get(scope.id) === scope
      ) {
        this.enqueue(scope, retryJob);
      }
    }, delay);
  }

  private settle(read: ActiveRead) {
    if (this.activeReads.get(read.entry.id) === read)
      this.activeReads.delete(read.entry.id);
    const current = this.host.getScopes().get(read.entry.id);
    if (current === read.entry && current.rerun) this.queueRerun(current);
    this.host.publish();
    this.drain();
  }

  private queueRerun(scope: ScopeEntry) {
    const rerun = scope.rerun;
    scope.rerun = undefined;
    this.cancelScopeRetry(scope);
    if (this.host.isSuspended()) {
      scope.queuedJob = undefined;
      scope.baselineDone = false;
      return;
    }
    scope.queuedJob = this.merge(scope.queuedJob, rerun!);
    if (!this.queue.includes(scope.id)) this.queue.push(scope.id);
  }

  private isCurrent(read: ActiveRead) {
    // This fence makes abort advisory: even adapters that resolve after abort cannot
    // publish for a replaced session, removed scope, or suspended app. Candidate
    // snapshots also require the same replacement attempt that started the read.
    return (
      !read.controller.signal.aborted &&
      this.host.isMounted() &&
      !this.host.isSuspended() &&
      this.host.getSessionKey() === read.sessionKey &&
      this.host.hasSession() &&
      this.host.getScopes().get(read.entry.id) === read.entry &&
      read.entry.version === read.version &&
      (read.job.kind === 'replacement'
        ? this.host.getReplacement()?.id === read.connectionAttemptId
        : this.host.getActiveAttemptId() === read.connectionAttemptId)
    );
  }

  private cancelScopeRetry(scope: ScopeEntry) {
    if (scope.retryTimer) clearTimeout(scope.retryTimer);
    scope.retryTimer = undefined;
    scope.retryJob = undefined;
  }

  private merge(existing: ReadJob | undefined, incoming: ReadJob): ReadJob {
    if (!existing) return incoming;
    if (incoming.kind === 'replacement') return incoming;
    if (existing.kind === 'replacement') return existing;
    if (existing.attemptId !== incoming.attemptId) return incoming;
    if (incoming.kind === 'recovery') return incoming;
    if (existing.kind === 'recovery') return existing;
    if (
      incoming.kind === 'baseline' ||
      incoming.kind === 'invalidation' ||
      incoming.kind === 'retry'
    ) {
      return {
        ...existing,
        remainingRetries: Math.max(
          existing.remainingRetries,
          incoming.remainingRetries,
        ),
      };
    }
    return existing;
  }
}
