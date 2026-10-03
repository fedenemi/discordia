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

export type RecoveryPass = {
  id: number;
  kind: RecoveryKind;
  target: string;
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
  heartbeatTimer?: ReturnType<typeof setTimeout>;
};

export type SessionView = Omit<
  NotificationSessionState,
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
