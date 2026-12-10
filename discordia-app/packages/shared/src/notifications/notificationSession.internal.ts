import type { ServerUnreadSnapshot } from './unread';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import type {
  NotificationSessionState,
  UnreadHealth,
} from './notificationSession.types';
import type { UnreadLiveConnection } from './unreadLive';

export type ReadKind =
  | 'baseline'
  | 'invalidation'
  | 'recovery'
  | 'fallback'
  | 'markAll'
  | 'retry'
  | 'replacement';
export type RecoveryKind =
  'delivery_gap' | 'recovery' | 'source_initial' | 'source_final';

export type RecoveryHeartbeatObservation = Readonly<{
  accepted: boolean;
  statusChanged: boolean;
  checkpointAdvanced: boolean;
  epochChanged: boolean;
  sequenceGap: boolean;
  target: string;
  advertisedGap: boolean;
}>;

export type RecoveryHost = Readonly<{
  scopes: () => Map<string, ScopeEntry>;
  active: () => ConnectionAttempt | undefined;
  enqueue: (scope: ScopeEntry, job: ReadJob) => void;
  publish: () => void;
  hasPendingRecoveryControl: () => boolean;
  noteRecoveryControlSnapshot: (scopeId: string, target: string) => void;
  removeRecoveryControlScopes: (ids: readonly string[]) => void;
  resetRecoveryControlBarrier: () => void;
}>;

export type DeferredRecovery = Readonly<{
  ids: readonly string[];
  kind: RecoveryKind;
  target: string;
  attempt: ConnectionAttempt;
  force: boolean;
}>;

export type SourceGapReceipt = Readonly<{
  attemptId: number;
  deliverySeq: string;
  all: boolean;
}>;

export type RecoveryPass = {
  id: number;
  kind: RecoveryKind;
  target: string;
  scopeTargets?: Map<string, string>;
  attemptId: number;
  ids: Set<string>;
  pending: Set<string>;
  failed: boolean;
  reconcilesGlobal: boolean;
};

export type ReadJob = {
  kind: ReadKind;
  remainingRetries: number;
  retryIndex: number;
  pass?: RecoveryPass;
  attemptId?: number;
};

export type ScopeEntry = {
  id: string;
  version: number;
  snapshot?: ServerUnreadSnapshot;
  health: UnreadHealth;
  baselineDone: boolean;
  fallbackUsed: boolean;
  receivedSeq: string;
  queuedJob?: ReadJob;
  retryJob?: ReadJob;
  retryTimer?: ReturnType<typeof setTimeout>;
  rerun?: ReadJob;
};

export type ActiveRead = {
  entry: ScopeEntry;
  version: number;
  controller: AbortController;
  job: ReadJob;
  connectionAttemptId?: number;
  sessionKey: string;
  reconcilesDelivery: string;
};

export type ConnectionAttempt = {
  id: number;
  controller: AbortController;
  connection: UnreadLiveConnection;
  ready: boolean;
  intentional: boolean;
  disconnected: boolean;
  candidate: boolean;
  accepted: Set<string>;
  baselineStarted: Set<string>;
  candidateStarted: Set<string>;
  candidateDenied: Set<string>;
  candidateSnapshots: Map<string, ServerUnreadSnapshot>;
  candidateCoverage: Map<string, string>;
  candidatePending: Set<string>;
  candidateDirty: Set<string>;
  candidateFailed: boolean;
  recoveryRequestPending: boolean;
  candidateRecoveryTargets: Map<string, string>;
  candidateRecoveryTarget?: string;
  candidateRecoveryCheckpointEpoch?: string;
  candidateRecoveryCheckpointSequence?: string;
  candidateRecoveryHealthy: boolean;
  candidateSourceInitialControlSeen: boolean;
  candidateSourceInitialCheckpointCaughtUp: boolean;
  candidateSourceInitialTarget?: string;
  candidateSourceInitialPending: Set<string>;
  candidateSourceInitialComplete: boolean;
  candidateSourceFinalControlSeen: boolean;
  candidateSourceFinalControlEpoch?: string;
  candidateSourceFinalControlSequence?: string;
  candidateSourceFinalTarget?: string;
  candidateSourceFinalPending: Set<string>;
  candidateSourceFinalComplete: boolean;
  candidateSourceHealthy: boolean;
  heartbeatEpoch?: string;
  heartbeatSeq?: string;
  heartbeatHealthy?: boolean;
  heartbeatDelivery: string;
  receivedDelivery: string;
  reconciledDelivery: string;
  candidateSourceTarget?: string;
  candidateSourceGapReceipt?: Readonly<{ all: boolean; deliverySeq: string }>;
  heartbeatTimer?: ReturnType<typeof setTimeout>;
};

export type SessionView = Omit<
  NotificationSessionState,
  | 'muteAdapter'
  | 'retainScopes'
  | 'removeScopes'
  | 'invalidate'
  | 'retry'
  | 'markAll'
  | 'suspend'
  | 'resume'
  | 'focus'
>;

export function sessionKey(session: AuthenticatedSession) {
  return `${session.identity.userId}\u0000${session.identity.sessionId}`;
}

export function maximumCounter(left: string, right: string) {
  return BigInt(left) >= BigInt(right) ? left : right;
}

export function isNewerCounter(left: string, right: string) {
  return BigInt(left) > BigInt(right);
}
