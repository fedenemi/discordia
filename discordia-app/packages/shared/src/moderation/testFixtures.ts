import { vi } from 'vitest';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import type {
  BanCommand,
  ModerationAdapter,
  ModerationPage,
  MemberMute,
  MuteCommand,
  ServerBan,
} from './moderation';
import type {
  ModerationAuditEntry,
  ModerationAuditPage,
} from './moderationAudit';
import type {
  CreateModerationReportCommand,
  ModerationReport,
  ModerationReportPage,
} from './moderationReports';

export const serverId = '11111111-1111-4111-8111-111111111111';
export const userId = '22222222-2222-4222-8222-222222222222';
export const membershipId = '33333333-3333-4333-8333-333333333333';
export const session: AuthenticatedSession = {
  accessToken: 'moderation-test-access',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '44444444-4444-4444-8444-444444444444',
    sessionId: '55555555-5555-4555-8555-555555555555',
    isStaff: false,
  },
};
export const member = {
  membershipId,
  userId,
  displayName: 'Alex',
  currentMute: null,
};
export const page: ModerationPage = {
  serverId,
  accessVersion: '9007199254740993',
  members: [member],
  nextCursor: null,
};
export const auditEntry: ModerationAuditEntry = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  action: 'user_banned',
  actorUserId: session.identity.userId,
  targetUserId: userId,
  occurredAt: '2026-10-31T12:00:00Z',
  channelId: null,
  messageId: null,
};
export const auditPage: ModerationAuditPage = {
  serverId,
  entries: [auditEntry],
  nextCursor: null,
};
export const command: BanCommand = {
  userId,
  requestId: '66666666-6666-4666-8666-666666666666',
  reason: 'Repeated harassment',
};
export const reportId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const reportRequestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const channelId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const messageId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
export function reportResult(
  input: CreateModerationReportCommand = {
    requestId: reportRequestId,
    target: { type: 'user', userId },
    reason: 'Repeated harassment',
  },
): ModerationReport {
  return {
    id: reportId,
    serverId,
    reporterUserId: session.identity.userId,
    requestId: input.requestId,
    target:
      input.target.type === 'user'
        ? input.target
        : {
            ...input.target,
            authorUserId: userId,
            messageCreatedAt: '2026-11-07T12:00:00Z',
          },
    reason: input.reason,
    status: 'pending',
    createdAt: '2026-11-08T12:00:00Z',
    resolvedAt: null,
    resolvedByUserId: null,
  };
}
export const reportPage: ModerationReportPage = {
  serverId,
  reports: [reportResult()],
  nextCursor: null,
};
export function banResult(input: BanCommand = command): ServerBan {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    serverId,
    userId: input.userId,
    actorId: session.identity.userId,
    requestId: input.requestId,
    reason: input.reason,
    createdAt: '2026-10-11T00:00:00Z',
    revokedAt: null,
    revokedBy: null,
  };
}
export function muteResult(input: MuteCommand): MemberMute {
  return {
    id: '88888888-8888-4888-8888-888888888888',
    serverId,
    membershipId: input.membershipId,
    actorId: session.identity.userId,
    requestId: input.requestId,
    reason: input.reason,
    createdAt: '2026-10-11T00:00:00Z',
    expiresAt: input.expiresAt,
    revokedAt: null,
    revokedBy: null,
  };
}
export function wireBan(input: BanCommand = command) {
  const ban = banResult(input);
  return {
    id: ban.id,
    server_id: serverId,
    user_id: input.userId,
    created_by_user_id: ban.actorId,
    request_id: ban.requestId,
    reason: ban.reason,
    created_at: ban.createdAt,
    revoked_at: ban.revokedAt,
    revoked_by_user_id: ban.revokedBy,
  };
}
export function adapterFixture(): ModerationAdapter {
  return {
    kick: vi.fn().mockResolvedValue(undefined),
    listAudit: vi.fn().mockResolvedValue(auditPage),
    listBans: vi
      .fn()
      .mockResolvedValue({ serverId, bans: [banResult()], nextCursor: null }),
    revokeBan: vi.fn().mockResolvedValue({
      ...banResult(),
      revokedAt: '2026-10-12T00:00:00Z',
      revokedBy: session.identity.userId,
    }),
    list: vi.fn().mockResolvedValue(page),
    names: vi.fn().mockResolvedValue(new Map([[userId, 'Alex']])),
    ban: vi
      .fn()
      .mockImplementation(async (_server, input: BanCommand) =>
        banResult(input),
      ),
    current: vi.fn().mockResolvedValue(banResult()),
    applyMute: vi
      .fn()
      .mockImplementation(async (_server, input: MuteCommand) =>
        muteResult(input),
      ),
    currentMute: vi.fn().mockImplementation(async (_server, target) =>
      muteResult({
        membershipId: target,
        requestId: '99999999-9999-4999-8999-999999999999',
        expiresAt: '2026-10-11T01:00:00Z',
        reason: null,
      }),
    ),
    revokeMute: vi.fn().mockResolvedValue(undefined),
    createReport: vi
      .fn()
      .mockImplementation(
        async (_server, input: CreateModerationReportCommand) =>
          reportResult(input),
      ),
    listReports: vi.fn().mockResolvedValue(reportPage),
    resolveReport: vi.fn().mockImplementation(async (_server, _id, status) => ({
      ...reportResult(),
      status,
      resolvedAt: '2026-11-08T13:00:00Z',
      resolvedByUserId: session.identity.userId,
    })),
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
