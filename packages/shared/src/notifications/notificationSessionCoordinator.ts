import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import {
  unreadErrorMessage,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import type { UnreadHealth } from './notificationSession.types';
import type {
  UnreadLiveAdapter,
  UnreadLiveControl,
  UnreadLiveListener,
} from './unreadLive';
import {
  maximumCounter,
  sessionKey,
  type ConnectionAttempt,
  type ScopeEntry,
  type SessionView,
} from './notificationSession.internal';
import { NotificationSessionRecovery } from './notificationSessionRecovery';
import { NotificationSessionReadScheduler } from './notificationSessionReadScheduler';
import { NotificationSessionCandidate } from './notificationSessionCandidate';
import { NotificationSessionReadResults } from './notificationSessionReadResults';
import { NotificationSessionActiveControls } from './notificationSessionActiveControls';

const MAX_SCOPES = 500;
const RECONNECT_DELAYS = [250, 1_000, 4_000, 30_000] as const;
const HEARTBEAT_TIMEOUT_MS = 4_000;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function initialNotificationSessionView(): SessionView {
  return {
    snapshots: {},
    health: 'loading',
    scopeHealth: {},
    loading: false,
    error: '',
    markingAll: false,
    markAllError: '',
  };
}

/** Owns the authenticated unread feed above navigation and serializes its HTTP snapshots. */
export class NotificationCoordinator {
  private view = initialNotificationSessionView();
  private readonly scopes = new Map<string, ScopeEntry>();
  private readonly deniedScopes = new Set<string>();
  private readonly suppressedScopes = new Set<string>();
  private readonly reauthorizingScopes = new Set<string>();
  private recovery!: NotificationSessionRecovery;
  private readScheduler!: NotificationSessionReadScheduler;
  private readResults!: NotificationSessionReadResults;
  private activeControls!: NotificationSessionActiveControls;
  private candidate!: NotificationSessionCandidate;
  private session?: AuthenticatedSession;
  private currentSessionKey = '';
  private lastAuthenticatedKey = '';
  private mounted = false;
  private suspended = false;
  private generation = 0;
  private scopeVersion = 0;
  private attemptId = 0;
  private readyAttemptId?: number;
  private active?: ConnectionAttempt;
  private replacement?: ConnectionAttempt;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectIndex = 0;
  private error = '';
  private markingController?: AbortController;
  private connectionUnavailable = false;

  constructor(
    private readonly adapter: UnreadAdapter,
    private readonly liveAdapter: UnreadLiveAdapter,
    private readonly publishView: (view: SessionView) => void,
    private readonly onActivity?: (kind: 'activity' | 'mention') => void,
  ) {
    this.initializeManagers();
  }

  private initializeManagers() {
    this.initializeRecovery();
    this.initializeReadResults();
    this.initializeActiveControls();
    this.initializeReadScheduler();
    this.initializeCandidate();
  }

  private initializeRecovery() {
    this.recovery = new NotificationSessionRecovery({
      scopes: () => this.recoveryScopes(),
      active: () => this.active,
      enqueue: (scope, job) => this.readScheduler.enqueue(scope, job),
      publish: () => this.publish(),
      hasPendingRecoveryControl: () =>
        this.activeControls.hasPendingRecoveryControl(),
      noteRecoveryControlSnapshot: (scopeId, target) =>
        this.activeControls.noteRecoveryControlSnapshot(scopeId, target),
      removeRecoveryControlScopes: (ids) =>
        this.activeControls.removeRecoveryControlScopes(ids),
      resetRecoveryControlBarrier: () =>
        this.activeControls.resetRecoveryControlBarrier(),
    });
  }

  private initializeReadResults() {
    this.readResults = new NotificationSessionReadResults({
      onActivity: this.onActivity,
      scopes: () => this.scopes,
      replacement: () => this.replacement,
      activeReady: () => Boolean(this.active?.ready),
      error: () => this.error,
      setError: (message) => {
        this.error = message;
      },
      enqueue: (scope, job) => this.readScheduler.enqueue(scope, job),
      closeAttempt: (attempt) => this.closeAttempt(attempt),
      clearReplacement: (attempt) => {
        if (this.replacement === attempt) this.replacement = undefined;
      },
      finishReplacement: (attempt) => this.finishReplacement(attempt),
      noteCandidateSnapshot: (attempt, scopeId, target, rerunScheduled) =>
        this.candidate.noteSnapshot(attempt, scopeId, target, rerunScheduled),
      denyScopes: (ids) => this.denyScopes(ids),
      recovery: this.recovery,
      publish: () => this.publish(),
    });
  }

  private initializeActiveControls() {
    this.activeControls = new NotificationSessionActiveControls({
      scopes: () => this.scopes,
      recoveryScopes: () => this.recoveryScopes(),
      suppressedScopes: () => this.suppressedScopes,
      recovery: this.recovery,
      enqueue: (scope, job) => this.readScheduler.enqueue(scope, job),
      denyScopes: (ids) => this.denyScopes(ids),
      suppressScopes: (ids) => this.suppressScopes(ids),
      setError: (message) => this.setError(message),
      reauthorizeSuppressed: (ids) => this.reauthorizeSuppressed(ids),
    });
  }

  private initializeReadScheduler() {
    this.readScheduler = new NotificationSessionReadScheduler({
      adapter: this.adapter,
      getSessionKey: () => this.currentSessionKey,
      hasSession: () => Boolean(this.session),
      isMounted: () => this.mounted,
      isSuspended: () => this.suspended,
      getActiveAttemptId: () => this.active?.id,
      getScopes: () => this.scopes,
      getReplacement: () => this.replacement,
      isSuppressed: (id) => this.suppressedScopes.has(id),
      snapshotTarget: (scope, job, attempt) =>
        attempt
          ? maximumCounter(attempt.receivedDelivery, attempt.heartbeatDelivery)
          : this.recovery.snapshotTarget(scope, job),
      onStarted: (scope, job) => this.readResults.onStarted(scope, job),
      onSuccess: (read, snapshot) => this.readResults.onSuccess(read, snapshot),
      onFailure: (read, failure) => this.readResults.onFailure(read, failure),
      publish: () => this.publish(),
    });
  }

  private initializeCandidate() {
    this.candidate = new NotificationSessionCandidate({
      scopes: () => this.scopes,
      recoveryScopes: () => this.recoveryScopes(),
      enqueueRead: (attempt, id) => this.enqueueCandidateRead(attempt, id),
      denyScopes: (ids) => this.denyScopes(ids),
      suppressScopes: (ids) => this.suppressScopes(ids),
      closeAttempt: (attempt) => this.closeAttempt(attempt),
      discard: (attempt) => {
        if (this.replacement === attempt) this.replacement = undefined;
      },
      finishReplacement: (attempt) => this.finishReplacement(attempt),
    });
  }

  mount() {
    if (this.mounted) return;
    this.mounted = true;
    this.unsubscribeSession = subscribeToSession(() => this.sessionChanged());
    this.sessionChanged();
  }

  private unsubscribeSession?: () => void;

  unmount() {
    this.mounted = false;
    this.unsubscribeSession?.();
    this.unsubscribeSession = undefined;
    this.stopSession(false);
  }

  private sessionChanged() {
    if (!this.mounted) return;
    const next = getActiveSession();
    if (!next) {
      if (this.session) this.stopSession(true);
      return;
    }
    const nextKey = sessionKey(next);
    if (!this.session || nextKey !== this.currentSessionKey) {
      const previousKey = this.currentSessionKey || this.lastAuthenticatedKey;
      this.stopSession(false);
      this.session = next;
      this.currentSessionKey = nextKey;
      this.lastAuthenticatedKey = nextKey;
      if (previousKey && previousKey !== nextKey) this.scopes.clear();
      this.deniedScopes.clear();
      this.suppressedScopes.clear();
      this.reauthorizingScopes.clear();
      this.clearSessionState();
      if (!this.suspended) this.openConnection(false);
      return;
    }
    const tokenChanged = this.session.accessToken !== next.accessToken;
    this.session = next;
    if (tokenChanged && !this.suspended) {
      // Access-token refresh is observed here; keep a ready socket serving until
      // the replacement has authorized its scopes and installed fresh snapshots.
      if (this.replacement) {
        this.closeAttempt(this.replacement);
        this.replacement = undefined;
      }
      if (
        this.active?.ready &&
        !this.active.disconnected &&
        this.desiredScopeIds().length > 0
      ) {
        this.openConnection(true);
      } else {
        this.clearReconnectTimer();
        this.closeAttempt(this.active);
        this.active = undefined;
        this.reconnectIndex = 0;
        this.openConnection(false);
      }
    }
  }

  private clearSessionState() {
    this.error = '';
    this.recovery.reset();
    this.readyAttemptId = undefined;
    this.connectionUnavailable = false;
    this.publish();
  }

  private stopSession(clearScopes: boolean) {
    // Unmount, logout, and identity changes retire both socket attempts and all
    // work they own; no retry, mutation, or late snapshot may publish afterward.
    this.clearReconnectTimer();
    this.closeAttempt(this.replacement);
    this.closeAttempt(this.active);
    this.replacement = undefined;
    this.active = undefined;
    this.markingController?.abort();
    this.markingController = undefined;
    this.readScheduler.abortAll();
    for (const scope of this.scopes.values()) this.clearScopeTimers(scope);
    if (clearScopes) {
      this.scopes.clear();
      this.deniedScopes.clear();
      this.suppressedScopes.clear();
      this.reauthorizingScopes.clear();
    }
    this.session = undefined;
    this.currentSessionKey = '';
    this.recovery.reset();
    this.error = '';
    this.view = {
      ...this.view,
      snapshots: {},
      health: 'loading',
      scopeHealth: {},
      loading: false,
      error: '',
      markingAll: false,
      markAllError: '',
    };
    this.publishView(this.view);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  private clearScopeTimers(scope: ScopeEntry) {
    if (scope.retryTimer) clearTimeout(scope.retryTimer);
    scope.retryTimer = undefined;
    scope.retryJob = undefined;
  }

  private recoveryScopes() {
    return new Map(
      [...this.scopes].filter(([id]) => !this.suppressedScopes.has(id)),
    );
  }

  private desiredScopeIds() {
    return [...this.scopes.keys()]
      .filter(
        (id) =>
          !this.suppressedScopes.has(id) || this.reauthorizingScopes.has(id),
      )
      .sort();
  }

  private publish() {
    const snapshots: Record<string, ServerUnreadSnapshot> = {};
    const scopeHealth: Record<string, UnreadHealth> = {};
    let loading = false;
    let stale = false;
    let recovering = false;
    for (const [id, scope] of this.scopes) {
      const suppressed = this.suppressedScopes.has(id);
      if (scope.snapshot && !suppressed) snapshots[id] = scope.snapshot;
      scopeHealth[id] = suppressed ? 'stale' : scope.health;
      loading ||=
        !scope.snapshot &&
        (scope.health === 'loading' || scope.health === 'recovering');
      stale ||=
        suppressed || scope.health === 'stale' || scope.health === 'error';
      recovering ||= !suppressed && scope.health === 'recovering';
    }
    const hasScopes = this.scopes.size > 0;
    const connected = Boolean(this.active?.ready && !this.active.disconnected);
    const allFresh = [...this.scopes.values()].every(
      (scope) => scope.snapshot && scope.health === 'live',
    );
    const health: UnreadHealth = !this.session
      ? 'loading'
      : stale
        ? 'stale'
        : this.recovery.isDegraded()
          ? recovering
            ? 'recovering'
            : 'stale'
          : connected && (!hasScopes || allFresh) && !recovering
            ? 'live'
            : recovering || hasScopes
              ? loading
                ? 'loading'
                : 'recovering'
              : 'loading';
    this.view = {
      snapshots,
      health,
      scopeHealth,
      loading,
      error: this.error,
      markingAll: Boolean(this.markingController),
      markAllError: this.view.markAllError,
    };
    if (this.mounted) this.publishView(this.view);
  }

  private setError(message: string) {
    if (this.error === message) return;
    this.error = message;
    this.publish();
  }

  private openConnection(candidate: boolean) {
    if (!this.session || this.suspended || !this.mounted) return;
    const id = ++this.attemptId;
    const controller = new AbortController();
    let attempt!: ConnectionAttempt;
    try {
      const connection = this.liveAdapter.connect(
        this.createListener(() => attempt),
        controller.signal,
      );
      attempt = this.createAttempt(id, controller, connection, candidate);
      this.installAttempt(attempt);
    } catch (error) {
      this.handleConnectionStartFailure(candidate, controller, error);
    }
  }

  private createListener(getAttempt: () => ConnectionAttempt) {
    return {
      onControl: (control: UnreadLiveControl) =>
        this.onControl(getAttempt(), control),
      onStatus: (status: 'connecting' | 'open' | 'error' | 'closed') =>
        this.onStatus(getAttempt(), status),
      onError: (error: unknown) => this.onConnectionError(getAttempt(), error),
    } satisfies UnreadLiveListener;
  }

  private createAttempt(
    id: number,
    controller: AbortController,
    connection: ConnectionAttempt['connection'],
    candidate: boolean,
  ): ConnectionAttempt {
    return {
      id,
      controller,
      connection,
      ready: false,
      intentional: false,
      disconnected: false,
      candidate,
      accepted: new Set(),
      baselineStarted: new Set(),
      candidateStarted: new Set(),
      candidateDenied: new Set(),
      candidateSnapshots: new Map(),
      candidateCoverage: new Map(),
      candidatePending: new Set(),
      candidateDirty: new Set(),
      candidateFailed: false,
      recoveryRequestPending: false,
      candidateRecoveryTargets: new Map(),
      candidateRecoveryHealthy: false,
      candidateSourceInitialControlSeen: false,
      candidateSourceInitialCheckpointCaughtUp: false,
      candidateSourceInitialPending: new Set(),
      candidateSourceInitialComplete: false,
      candidateSourceFinalControlSeen: false,
      candidateSourceFinalPending: new Set(),
      candidateSourceFinalComplete: false,
      candidateSourceHealthy: false,
      heartbeatDelivery: '0',
      receivedDelivery: '0',
      reconciledDelivery: '0',
    };
  }

  private installAttempt(attempt: ConnectionAttempt) {
    if (attempt.candidate) this.replacement = attempt;
    else {
      this.active = attempt;
      this.publish();
    }
    attempt.connection.setScopes(
      this.desiredScopeIds(),
      String(this.generation),
    );
  }

  private handleConnectionStartFailure(
    candidate: boolean,
    controller: AbortController,
    error: unknown,
  ) {
    controller.abort();
    this.error = unreadErrorMessage(error);
    if (!candidate) {
      this.connectionUnavailable = true;
      this.fallbackScopes();
    }
    this.publish();
    if (!candidate) this.scheduleReconnect();
  }

  private closeAttempt(attempt?: ConnectionAttempt) {
    if (!attempt || attempt.intentional) return;
    attempt.intentional = true;
    if (attempt.heartbeatTimer) clearTimeout(attempt.heartbeatTimer);
    if (attempt.candidate) this.readScheduler.abortCandidateReads(attempt.id);
    attempt.controller.abort();
    attempt.connection.close();
  }

  private onStatus(
    attempt: ConnectionAttempt,
    status: 'connecting' | 'open' | 'error' | 'closed',
  ) {
    if (!attempt || attempt.intentional || attempt.disconnected) return;
    if (status === 'connecting' || status === 'open') return;
    attempt.disconnected = true;
    if (attempt.heartbeatTimer) clearTimeout(attempt.heartbeatTimer);
    if (attempt.candidate) {
      if (this.replacement === attempt) {
        this.closeAttempt(attempt);
        this.replacement = undefined;
      }
      return;
    }
    if (this.active === attempt) {
      if (!attempt.ready) this.fallbackScopes();
      this.active = undefined;
      this.connectionUnavailable = true;
      for (const scope of this.scopes.values()) {
        if (scope.snapshot) scope.health = 'stale';
        else scope.health = 'recovering';
      }
      this.scheduleReconnect();
      attempt.controller.abort();
      attempt.connection.close();
      this.publish();
    }
  }

  private onConnectionError(attempt: ConnectionAttempt, failure: unknown) {
    if (!attempt || attempt.intentional || attempt.disconnected) return;
    if (attempt.candidate) {
      attempt.candidateFailed = true;
      this.closeAttempt(attempt);
      if (this.replacement === attempt) this.replacement = undefined;
      return;
    }
    this.error = 'No pudimos mantener actualizada la actividad sin leer.';
    this.fallbackScopes();
    this.publish();
    this.onStatus(attempt, 'error');
    void failure;
  }

  private fallbackScopes() {
    for (const scope of this.scopes.values()) {
      if (scope.fallbackUsed || this.suppressedScopes.has(scope.id)) continue;
      scope.fallbackUsed = true;
      this.readScheduler.enqueue(scope, {
        kind: 'fallback',
        remainingRetries: 0,
        retryIndex: 0,
      });
    }
  }

  private scheduleReconnect() {
    if (!this.mounted || !this.session || this.suspended || this.reconnectTimer)
      return;
    const delay =
      RECONNECT_DELAYS[
        Math.min(this.reconnectIndex, RECONNECT_DELAYS.length - 1)
      ];
    this.reconnectIndex += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.active && !this.suspended && this.session)
        this.openConnection(false);
    }, delay);
  }

  private armHeartbeat(attempt: ConnectionAttempt) {
    if (attempt.heartbeatTimer) clearTimeout(attempt.heartbeatTimer);
    attempt.heartbeatTimer = setTimeout(() => {
      if (attempt !== this.active || !attempt.ready || attempt.disconnected)
        return;
      this.recovery.onSilence(attempt);
    }, HEARTBEAT_TIMEOUT_MS);
  }

  private onControl(attempt: ConnectionAttempt, control: UnreadLiveControl) {
    if (
      !attempt ||
      attempt.intentional ||
      attempt.disconnected ||
      !this.session
    )
      return;
    if (control.type === 'notification.ready.v1') {
      this.handleReady(attempt, control);
      return;
    }
    if (attempt.candidate && attempt !== this.active) {
      this.candidate.handle(attempt, control);
      return;
    }
    if (attempt !== this.active) return;
    this.activeControls.handle(attempt, control, () =>
      this.armHeartbeat(attempt),
    );
  }

  private handleReady(
    attempt: ConnectionAttempt,
    control: Extract<UnreadLiveControl, { type: 'notification.ready.v1' }>,
  ) {
    attempt.ready = true;
    control.server_ids.forEach((id) => {
      attempt.accepted.add(id);
      attempt.candidateDenied.delete(id);
    });
    if (attempt.candidate) {
      this.beginReplacement(attempt);
      return;
    }
    if (this.active !== attempt) return;
    this.promoteReadyAttempt(attempt);
    this.restoreReauthorizedScopes(control.server_ids);
    this.armHeartbeat(attempt);
    control.server_ids.forEach((id) => this.startBaseline(attempt, id));
    this.publish();
  }

  private promoteReadyAttempt(attempt: ConnectionAttempt) {
    if (this.readyAttemptId === attempt.id) return;
    attempt.receivedDelivery = '0';
    attempt.heartbeatDelivery = '0';
    attempt.heartbeatEpoch = undefined;
    attempt.heartbeatSeq = undefined;
    this.scopes.forEach((scope) => {
      scope.receivedSeq = '0';
    });
    this.recovery.resetForAttempt(attempt);
    this.readyAttemptId = attempt.id;
    this.reconnectIndex = 0;
    this.connectionUnavailable = false;
    this.clearReconnectTimer();
    this.error = '';
  }

  private restoreReauthorizedScopes(serverIds: readonly string[]) {
    const restored: string[] = [];
    for (const id of serverIds) {
      if (
        !this.suppressedScopes.has(id) ||
        !this.reauthorizingScopes.delete(id)
      )
        continue;
      this.suppressedScopes.delete(id);
      restored.push(id);
      const scope = this.scopes.get(id);
      if (scope) {
        scope.snapshot = undefined;
        scope.baselineDone = false;
        scope.health = 'loading';
      }
      this.active?.baselineStarted.delete(id);
    }
    if (restored.length) this.recovery.onScopesChanged();
  }

  private startBaseline(attempt: ConnectionAttempt, id: string) {
    // Wait for ready to authorize this exact scope before issuing its HTTP read;
    // an open socket or a transport receipt alone is not readiness.
    if (this.suppressedScopes.has(id) || attempt.baselineStarted.has(id))
      return;
    attempt.baselineStarted.add(id);
    const scope = this.scopes.get(id);
    if (!scope) return;
    scope.health = scope.snapshot ? 'recovering' : 'loading';
    this.readScheduler.enqueue(scope, {
      kind: 'baseline',
      remainingRetries: 3,
      retryIndex: 0,
      attemptId: attempt.id,
    });
  }

  private beginReplacement(attempt: ConnectionAttempt) {
    if (this.replacement !== attempt || !attempt.ready) return;
    const ids = this.desiredScopeIds().filter((id) => attempt.accepted.has(id));
    for (const id of ids) {
      if (attempt.candidateStarted.has(id)) continue;
      attempt.candidateStarted.add(id);
      this.candidate.scopeAccepted(attempt, id);
      attempt.candidatePending.add(id);
      const scope = this.scopes.get(id);
      if (scope)
        this.readScheduler.enqueue(scope, {
          kind: 'replacement',
          remainingRetries: 3,
          retryIndex: 0,
          attemptId: attempt.id,
        });
    }
    this.finishReplacement(attempt);
  }

  private enqueueCandidateRead(attempt: ConnectionAttempt, id: string) {
    const scope = this.scopes.get(id);
    if (
      !scope ||
      this.suppressedScopes.has(id) ||
      !attempt.accepted.has(id) ||
      this.replacement !== attempt
    )
      return;
    const read = this.readScheduler.getActiveRead(id);
    if (read?.job.kind === 'replacement' && read.job.attemptId === attempt.id) {
      attempt.candidateDirty.add(id);
    }
    attempt.candidatePending.add(id);
    this.readScheduler.enqueue(scope, {
      kind: 'replacement',
      remainingRetries: 3,
      retryIndex: 0,
      attemptId: attempt.id,
    });
  }

  private finishReplacement(attempt: ConnectionAttempt) {
    // Keep the old token's feed open until this candidate has drained its own
    // delivery, snapshot, and healthy-checkpoint/source barriers.
    if (
      this.replacement !== attempt ||
      attempt.candidateFailed ||
      !this.candidate.canPromote(attempt) ||
      attempt.candidatePending.size ||
      this.desiredScopeIds().some(
        (id) => !attempt.accepted.has(id) && !attempt.candidateDenied.has(id),
      )
    )
      return;
    // Candidate reads used the replacement credentials, so install their snapshots
    // before closing the old token. The candidate also carries any completed source
    // barrier so promotion does not demand evidence it already received.
    const previous = this.active;
    this.active = attempt;
    this.replacement = undefined;
    attempt.candidate = false;
    this.scopes.forEach((scope) => {
      scope.receivedSeq = '0';
    });
    this.restoreReauthorizedScopes([...attempt.accepted]);
    for (const [id, snapshot] of attempt.candidateSnapshots) {
      const scope = this.scopes.get(id);
      if (scope) {
        scope.snapshot = snapshot;
        scope.baselineDone = true;
        attempt.baselineStarted.add(id);
      }
    }
    this.recovery.promoteReplacement(attempt, attempt.candidateCoverage);
    for (const [id, snapshot] of attempt.candidateSnapshots) {
      const scope = this.scopes.get(id);
      if (scope?.snapshot === snapshot)
        scope.health = this.suppressedScopes.has(id)
          ? 'stale'
          : this.recovery.isDegraded()
            ? 'recovering'
            : 'live';
    }
    this.readyAttemptId = attempt.id;
    this.reconnectIndex = 0;
    if (previous) this.closeAttempt(previous);
    this.armHeartbeat(attempt);
    this.error = '';
    this.publish();
  }

  private retainScopes(serverIds: readonly string[]) {
    const unique = [...new Set(serverIds)];
    if (!this.validateRetainedScopes(unique)) return;
    unique.forEach((id) => {
      if (!this.scopes.has(id)) this.deniedScopes.delete(id);
    });
    this.reauthorizeSuppressed(unique);
    const added = unique.filter(
      (id) =>
        !this.scopes.has(id) &&
        !this.deniedScopes.has(id) &&
        !this.suppressedScopes.has(id),
    );
    if (!this.canRetainScopeCount(added)) return;
    added.forEach((id) => this.createScope(id));
    if (added.length) this.finishRetainingScopes(added);
  }

  private validateRetainedScopes(ids: readonly string[]) {
    if (ids.every((id) => uuidPattern.test(id))) return true;
    this.setError('No pudimos registrar uno de tus servidores.');
    return false;
  }

  private canRetainScopeCount(added: readonly string[]) {
    if (this.scopes.size + added.length <= MAX_SCOPES) return true;
    this.setError('No se pudieron actualizar todos los indicadores.');
    return false;
  }

  private createScope(id: string) {
    this.scopes.set(id, {
      id,
      version: ++this.scopeVersion,
      health: 'loading',
      baselineDone: false,
      fallbackUsed: false,
      receivedSeq: '0',
    });
  }

  private finishRetainingScopes(added: readonly string[]) {
    this.recovery.onScopesChanged();
    this.generation += 1;
    const ids = this.desiredScopeIds();
    this.active?.connection.setScopes(ids, String(this.generation));
    this.replacement?.connection.setScopes(ids, String(this.generation));
    this.error = '';
    if (this.connectionUnavailable) this.scheduleFallbackReads(added);
    this.publish();
  }

  private scheduleFallbackReads(added: readonly string[]) {
    for (const id of added) {
      const scope = this.scopes.get(id);
      if (!scope || this.suppressedScopes.has(id) || scope.fallbackUsed)
        continue;
      scope.fallbackUsed = true;
      this.readScheduler.enqueue(scope, {
        kind: 'fallback',
        remainingRetries: 0,
        retryIndex: 0,
      });
    }
  }

  private removeScopes(serverIds: readonly string[]) {
    let changed = false;
    for (const id of serverIds) {
      const scope = this.scopes.get(id);
      if (!scope) continue;
      changed = true;
      this.clearScopeTimers(scope);
      this.readScheduler.abortScope(id);
      this.scopes.delete(id);
      this.suppressedScopes.delete(id);
      this.reauthorizingScopes.delete(id);
      this.active?.baselineStarted.delete(id);
      this.replacement?.candidateStarted.delete(id);
      this.replacement?.candidateSnapshots.delete(id);
      this.replacement?.candidateCoverage.delete(id);
      this.replacement?.candidateDirty.delete(id);
      this.replacement?.candidatePending.delete(id);
      if (this.replacement) this.candidate.scopeRemoved(this.replacement, id);
    }
    if (!changed) return;
    this.recovery.removeScopes(serverIds);
    this.recovery.onScopesChanged();
    this.generation += 1;
    const ids = this.desiredScopeIds();
    this.active?.connection.setScopes(ids, String(this.generation));
    this.replacement?.connection.setScopes(ids, String(this.generation));
    this.publish();
    if (this.replacement) this.finishReplacement(this.replacement);
  }

  private denyScopes(serverIds: readonly string[]) {
    serverIds.forEach((id) => this.deniedScopes.add(id));
    this.removeScopes(serverIds);
  }

  private suppressScopes(serverIds: readonly string[]) {
    for (const id of serverIds) {
      this.suppressedScopes.add(id);
      this.reauthorizingScopes.delete(id);
      const scope = this.scopes.get(id);
      if (!scope) continue;
      this.clearScopeTimers(scope);
      this.readScheduler.abortScope(id);
      scope.snapshot = undefined;
      scope.baselineDone = false;
      scope.queuedJob = undefined;
      scope.rerun = undefined;
      scope.health = 'stale';
    }
    this.recovery.suppressScopes(serverIds);
    this.publish();
  }

  private retry() {
    if (this.suspended) return;
    this.error = '';
    this.reauthorizeSuppressed([...this.suppressedScopes]);
    const recoverAll = Boolean(
      this.active?.ready && this.recovery.isDegraded(),
    );
    if (recoverAll && this.active) this.recovery.retry(this.active);
    for (const scope of this.scopes.values()) {
      if (
        recoverAll ||
        this.suppressedScopes.has(scope.id) ||
        scope.health === 'live'
      )
        continue;
      this.readScheduler.enqueue(scope, {
        kind: 'retry',
        remainingRetries: 3,
        retryIndex: 0,
      });
    }
    if (!this.active && this.session && !this.suspended) {
      this.clearReconnectTimer();
      this.reconnectIndex = 0;
      this.openConnection(false);
    }
    this.publish();
  }

  private focus() {
    if (
      this.suppressedScopes.size === 0 &&
      [...this.scopes.values()].every((scope) => scope.health === 'live') &&
      this.active?.ready
    )
      return;
    this.retry();
  }

  private reauthorizeSuppressed(serverIds: readonly string[]) {
    const ids = serverIds.filter(
      (id) =>
        this.suppressedScopes.has(id) &&
        this.scopes.has(id) &&
        !this.reauthorizingScopes.has(id),
    );
    if (ids.length === 0) return;
    ids.forEach((id) => this.reauthorizingScopes.add(id));
    this.generation += 1;
    const desired = this.desiredScopeIds();
    this.active?.connection.setScopes(desired, String(this.generation));
    this.replacement?.connection.setScopes(desired, String(this.generation));
    if (!this.active && this.session && !this.suspended)
      this.openConnection(false);
    this.publish();
  }

  /**
   * Bulk mark-all can partially apply before failing. Refresh every unsuppressed
   * scope after any current-session completion, so a failure never guesses which
   * server mutations committed and never retries the write automatically.
   */
  private async markAll() {
    if (!this.adapter.markAll || this.markingController || !this.session)
      return;
    const controller = new AbortController();
    this.markingController = controller;
    this.view = { ...this.view, markingAll: true, markAllError: '' };
    this.publish();
    const key = this.currentSessionKey;
    try {
      await this.adapter.markAll(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted && key === this.currentSessionKey) {
        this.view = { ...this.view, markAllError: unreadErrorMessage(failure) };
      }
    } finally {
      if (this.markingController === controller)
        this.markingController = undefined;
      if (!controller.signal.aborted && key === this.currentSessionKey) {
        this.view = { ...this.view, markingAll: false };
        for (const scope of this.scopes.values()) {
          if (this.suppressedScopes.has(scope.id)) continue;
          this.readScheduler.enqueue(scope, {
            kind: 'markAll',
            remainingRetries: 3,
            retryIndex: 0,
          });
        }
      }
      this.publish();
    }
  }

  private suspend() {
    if (this.suspended) return;
    this.suspended = true;
    this.clearReconnectTimer();
    this.closeAttempt(this.replacement);
    this.closeAttempt(this.active);
    this.replacement = undefined;
    this.active = undefined;
    this.readScheduler.clearForSuspension(this.scopes.values());
    for (const scope of this.scopes.values()) {
      this.clearScopeTimers(scope);
      if (scope.snapshot) scope.health = 'stale';
    }
    this.recovery.reset();
    this.publish();
  }

  private resume() {
    if (!this.suspended) return;
    this.suspended = false;
    if (this.session) this.openConnection(false);
  }

  retain = (ids: readonly string[]) => this.retainScopes(ids);
  remove = (ids: readonly string[]) => this.removeScopes(ids);
  invalidate = (id: string) => {
    const scope = this.scopes.get(id);
    if (scope && !this.suppressedScopes.has(id)) {
      this.readScheduler.enqueue(scope, {
        kind: 'invalidation',
        remainingRetries: 3,
        retryIndex: 0,
      });
    }
  };
  retryNow = () => this.retry();
  markAllNow = () => this.markAll();
  suspendNow = () => this.suspend();
  resumeNow = () => this.resume();
  focusNow = () => this.focus();
}
