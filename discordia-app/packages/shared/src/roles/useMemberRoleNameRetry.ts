import { useCallback, useRef } from 'react';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { ScopeRef } from './memberRoleScope';
import type { NameRead, NameRuntime } from './memberRoleNames.types';
import { emptyNameState, readMemberProfiles } from './memberRoleNames.utils';

type RetryContext = Readonly<{
  scopeVersion: number;
  scopeRef: ScopeRef;
  reader: ProfileNamesReader;
  runtime: NameRuntime;
}>;

function retryIsCurrent(
  context: RetryContext,
  owner: NameRead,
  membershipId: string,
  userId: string,
): boolean {
  const { runtime } = context;
  return (
    runtime.mounted.current &&
    runtime.scopeVersionRef.current === owner.scopeVersion &&
    runtime.membersKeyRef.current === owner.membersKey &&
    runtime.activeReads.current.has(owner) &&
    !owner.controller.signal.aborted &&
    runtime.membersRef.current.get(membershipId)?.userId === userId
  );
}

function recordRetry(
  context: RetryContext,
  membershipId: string,
  status: 'missing' | 'failed' | 'resolved',
  profile?: {
    displayName: string;
    avatarUrl?: string | null;
    customStatus?: string;
  },
): void {
  context.runtime.commit(context.scopeVersion, (previous) => {
    const names = new Map(previous.names);
    names.set(
      membershipId,
      status === 'resolved'
        ? {
            status,
            displayName: profile?.displayName ?? '',
            ...(profile?.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
            ...(profile?.customStatus !== undefined
              ? { customStatus: profile.customStatus }
              : {}),
          }
        : { status },
    );
    return { ...previous, names };
  });
}

async function performRetry(
  context: RetryContext,
  membershipId: string,
  userId: string,
  owner: NameRead,
): Promise<void> {
  try {
    const result = await readMemberProfiles(
      context.reader,
      [userId],
      owner.controller.signal,
    );
    if (!retryIsCurrent(context, owner, membershipId, userId)) return;
    const profile = result.get(userId);
    recordRetry(
      context,
      membershipId,
      profile === undefined ? 'missing' : 'resolved',
      profile,
    );
  } catch {
    if (retryIsCurrent(context, owner, membershipId, userId))
      recordRetry(context, membershipId, 'failed');
  } finally {
    finishRetry(context, membershipId, owner);
  }
}

function finishRetry(
  context: RetryContext,
  membershipId: string,
  owner: NameRead,
): void {
  const { runtime, scopeVersion } = context;
  runtime.activeReads.current.delete(owner);
  if (runtime.retries.current.get(membershipId) === owner)
    runtime.retries.current.delete(membershipId);
  const anotherRead = [...runtime.activeReads.current].some(
    (read) => read.scopeVersion === scopeVersion,
  );
  if (runtime.mounted.current && !anotherRead) {
    runtime.commit(scopeVersion, (previous) => ({
      ...previous,
      loading: false,
    }));
  }
}

function queueRetry(
  context: RetryContext,
  membershipId: string,
  userId: string,
  pending: NameRead,
  latestRetry: { current: (id: string) => Promise<void> },
): Promise<void> {
  const { runtime, scopeVersion, scopeRef } = context;
  const membersKey = runtime.membersKeyRef.current;
  const sessionKey = scopeRef.current.sessionKey;
  return (pending.promise ?? Promise.resolve()).then(() => {
    const stillCurrent =
      runtime.mounted.current &&
      runtime.scopeVersionRef.current === scopeVersion &&
      runtime.membersKeyRef.current === membersKey &&
      scopeRef.current.sessionKey === sessionKey &&
      runtime.membersRef.current.get(membershipId)?.userId === userId;
    if (stillCurrent) return latestRetry.current(membershipId);
  });
}

function beginRetry(
  context: RetryContext,
  membershipId: string,
  userId: string,
) {
  const { runtime, scopeVersion } = context;
  const owner: NameRead = {
    scopeVersion,
    membersKey: runtime.membersKeyRef.current,
    controller: new AbortController(),
  };
  runtime.activeReads.current.add(owner);
  runtime.retries.current.set(membershipId, owner);
  runtime.commit(scopeVersion, (previous) => {
    const names = new Map(previous.names);
    names.set(membershipId, { status: 'loading' });
    return { ...previous, names, loading: true };
  });
  owner.promise = performRetry(context, membershipId, userId, owner);
  return owner.promise;
}

function retryMember(
  context: RetryContext,
  membershipId: string,
  latestRetry: { current: (id: string) => Promise<void> },
): Promise<void> {
  const { runtime, scopeVersion, scopeRef } = context;
  if (
    !runtime.mounted.current ||
    runtime.scopeVersionRef.current !== scopeVersion ||
    scopeRef.current.sessionKey === null
  ) {
    return Promise.resolve();
  }
  const existing = runtime.retries.current.get(membershipId);
  if (existing?.promise) return existing.promise;
  const member = runtime.membersRef.current.get(membershipId);
  const state =
    runtime.stateRef.current.scopeVersion === scopeVersion
      ? runtime.stateRef.current
      : emptyNameState(scopeVersion);
  const status = state.names.get(membershipId)?.status;
  if (!member || (status !== 'missing' && status !== 'failed'))
    return Promise.resolve();
  const pending = runtime.automaticRead.current;
  if (pending?.scopeVersion === scopeVersion && pending.promise)
    return queueRetry(
      context,
      membershipId,
      member.userId,
      pending,
      latestRetry,
    );
  return beginRetry(context, membershipId, member.userId);
}

/** Expose an explicit one-member retry, serialized behind any active batch. */
export function useMemberRoleNameRetry(context: RetryContext) {
  const latestRetry = useRef<(id: string) => Promise<void>>(
    async () => undefined,
  );
  const retry = useCallback(
    (membershipId: string) => retryMember(context, membershipId, latestRetry),
    [context],
  );
  latestRetry.current = retry;
  return retry;
}
