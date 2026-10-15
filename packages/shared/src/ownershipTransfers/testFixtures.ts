import { vi } from 'vitest';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import type { ServerMemberPage } from '../roles/memberRoles';
import type {
  OwnershipTransfer,
  OwnershipTransfersAdapter,
} from './ownershipTransfers';

export const serverId = '11111111-1111-4111-8111-111111111111';
export const ownerMembershipId = '22222222-2222-4222-8222-222222222222';
export const targetMembershipId = '33333333-3333-4333-8333-333333333333';
export const replacementMembershipId = '44444444-4444-4444-8444-444444444444';
export const transferId = '55555555-5555-4555-8555-555555555555';
export const ownerUserId = '66666666-6666-4666-8666-666666666666';
export const targetUserId = '77777777-7777-4777-8777-777777777777';
export const commonUserId = '88888888-8888-4888-8888-888888888888';

export const ownerSession: AuthenticatedSession = {
  accessToken: 'ownership-owner-access',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: ownerUserId,
    sessionId: '99999999-9999-4999-8999-999999999999',
    isStaff: false,
  },
};

export const targetSession: AuthenticatedSession = {
  ...ownerSession,
  accessToken: 'ownership-target-access',
  identity: {
    ...ownerSession.identity,
    userId: targetUserId,
    sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  },
};

export const commonSession: AuthenticatedSession = {
  ...ownerSession,
  accessToken: 'ownership-common-access',
  identity: {
    ...ownerSession.identity,
    userId: commonUserId,
    sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  },
};

export const pendingTransfer: OwnershipTransfer = {
  id: transferId,
  serverId,
  fromUserId: ownerUserId,
  toUserId: targetUserId,
  targetMembershipId,
  status: 'pending',
  createdAt: '2026-10-14T12:00:00Z',
  resolvedAt: null,
};

export function transfer(
  status: OwnershipTransfer['status'] = 'pending',
): OwnershipTransfer {
  return {
    ...pendingTransfer,
    status,
    resolvedAt: status === 'pending' ? null : '2026-10-14T12:05:00Z',
  };
}

export function wireTransfer(status: OwnershipTransfer['status'] = 'pending') {
  const value = transfer(status);
  return {
    id: value.id,
    server_id: value.serverId,
    from_user_id: value.fromUserId,
    to_user_id: value.toUserId,
    target_membership_id: value.targetMembershipId,
    status: value.status,
    created_at: value.createdAt,
    resolved_at: value.resolvedAt,
  };
}

export const firstRosterPage: ServerMemberPage = {
  serverId,
  accessVersion: '41',
  members: [
    { membershipId: ownerMembershipId, userId: ownerUserId },
    { membershipId: targetMembershipId, userId: targetUserId },
  ],
  nextCursor: 'second-page',
};

export const completeRosterPage: ServerMemberPage = {
  serverId,
  accessVersion: '41',
  members: [
    { membershipId: replacementMembershipId, userId: commonUserId },
    {
      membershipId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    },
  ],
  nextCursor: null,
};

export function ownershipAdapter(): OwnershipTransfersAdapter {
  return {
    pending: vi.fn(async () => null),
    propose: vi.fn(async () => pendingTransfer),
    resolve: vi.fn(async (_server, _transfer, decision) => transfer(decision)),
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
