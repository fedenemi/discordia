import { useEffect, useRef } from 'react';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { ScopeRef } from './memberRoleScope';
import type { ServerMemberRef } from './memberRoles';
import type {
  MemberRoleName,
  NameRead,
  NameRuntime,
  NameState,
} from './memberRoleNames.types';
import type { ProfileSummary } from '../profile/gatewayProfileNames';
import { emptyNameState, readMemberProfiles } from './memberRoleNames.utils';

type ReadContext = Readonly<{
  scopeVersion: number;
  membersKey: string;
  members: readonly ServerMemberRef[];
  reader: ProfileNamesReader;
  scopeRef: ScopeRef;
  runtime: NameRuntime;
}>;

function visibleNameState(
  members: readonly ServerMemberRef[],
  previous: NameState,
  version: number,
): NameState {
  const names = new Map<string, MemberRoleName>();
  const memberUserIds = new Map<string, string>();
  for (const member of members) {
    const sameUser =
      previous.memberUserIds.get(member.membershipId) === member.userId;
    const priorName = sameUser
      ? previous.names.get(member.membershipId)
      : undefined;
    memberUserIds.set(member.membershipId, member.userId);
    names.set(member.membershipId, priorName ?? { status: 'loading' });
  }
  return { scopeVersion: version, names, memberUserIds, loading: false };
}

function retireOutdatedReads(
  runtime: NameRuntime,
  version: number,
  key: string,
) {
  for (const read of runtime.activeReads.current) {
    if (read.scopeVersion === version && read.membersKey === key) continue;
    read.controller.abort();
    runtime.activeReads.current.delete(read);
    for (const [membershipId, retry] of runtime.retries.current) {
      if (retry === read) runtime.retries.current.delete(membershipId);
    }
    if (runtime.automaticRead.current === read)
      runtime.automaticRead.current = undefined;
  }
}

function currentRead(runtime: NameRuntime, owner: NameRead): boolean {
  return (
    runtime.mounted.current &&
    runtime.scopeVersionRef.current === owner.scopeVersion &&
    runtime.membersKeyRef.current === owner.membersKey &&
    runtime.activeReads.current.has(owner) &&
    !owner.controller.signal.aborted
  );
}

function recordBatch(
  context: ReadContext,
  batch: readonly string[],
  resolved?: ReadonlyMap<string, ProfileSummary | undefined>,
): void {
  context.runtime.commit(context.scopeVersion, (previous) => {
    const names = new Map(previous.names);
    for (const member of context.runtime.membersRef.current.values()) {
      if (!batch.includes(member.userId)) continue;
      if (names.get(member.membershipId)?.status !== 'loading') continue;
      const profile = resolved?.get(member.userId);
      names.set(
        member.membershipId,
        resolved
          ? profile === undefined
            ? { status: 'missing' }
            : {
                status: 'resolved',
                displayName: profile.displayName,
                ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
                ...(profile.customStatus !== undefined
                  ? { customStatus: profile.customStatus }
                  : {}),
              }
          : { status: 'failed' },
      );
    }
    return { ...previous, names };
  });
}

async function readBatches(
  context: ReadContext,
  owner: NameRead,
  userIds: readonly string[],
): Promise<void> {
  for (let offset = 0; offset < userIds.length; offset += 50) {
    const batch = userIds.slice(offset, offset + 50);
    if (!currentRead(context.runtime, owner)) return;
    try {
      const result = await readMemberProfiles(
        context.reader,
        batch,
        owner.controller.signal,
      );
      if (!currentRead(context.runtime, owner)) return;
      const resolved = new Map<string, ProfileSummary | undefined>();
      for (const userId of batch) resolved.set(userId, result.get(userId));
      recordBatch(context, batch, resolved);
    } catch {
      if (!currentRead(context.runtime, owner)) return;
      recordBatch(context, batch);
    }
  }
  if (currentRead(context.runtime, owner)) {
    context.runtime.commit(context.scopeVersion, (previous) => ({
      ...previous,
      loading: false,
    }));
  }
}

function beginAutomaticRead(
  context: ReadContext,
  unresolved: readonly string[],
): () => void {
  const owner: NameRead = {
    scopeVersion: context.scopeVersion,
    membersKey: context.membersKey,
    controller: new AbortController(),
  };
  context.runtime.activeReads.current.add(owner);
  context.runtime.automaticRead.current = owner;
  owner.promise = readBatches(context, owner, unresolved).finally(() => {
    context.runtime.activeReads.current.delete(owner);
    if (context.runtime.automaticRead.current === owner)
      context.runtime.automaticRead.current = undefined;
  });
  return () => {
    owner.controller.abort();
    context.runtime.activeReads.current.delete(owner);
    if (context.runtime.automaticRead.current === owner)
      context.runtime.automaticRead.current = undefined;
  };
}

/** Resolve the currently displayed roster in bounded sequential batches. */
export function useAutomaticMemberRoleNameReads(
  scopeVersion: number,
  membersKey: string,
  members: readonly ServerMemberRef[],
  reader: ProfileNamesReader,
  scopeRef: ScopeRef,
  runtime: NameRuntime,
): void {
  const latestMembers = useRef(members);
  latestMembers.current = members;
  useEffect(() => {
    const context = {
      scopeVersion,
      membersKey,
      members: latestMembers.current,
      reader,
      scopeRef,
      runtime,
    };
    const { members } = context;
    const previous =
      runtime.stateRef.current.scopeVersion === scopeVersion
        ? runtime.stateRef.current
        : emptyNameState(scopeVersion);
    const next = visibleNameState(members, previous, scopeVersion);
    retireOutdatedReads(runtime, scopeVersion, membersKey);
    if (scopeRef.current.sessionKey === null) {
      runtime.commit(scopeVersion, () => emptyNameState(scopeVersion));
      return;
    }
    const unresolved = [
      ...new Set(
        members
          .filter(
            (member) =>
              next.names.get(member.membershipId)?.status === 'loading',
          )
          .map((member) => member.userId),
      ),
    ];
    runtime.commit(scopeVersion, () => ({
      ...next,
      loading: unresolved.length > 0,
    }));
    if (unresolved.length === 0) return;
    return beginAutomaticRead(context, unresolved);
  }, [membersKey, reader, runtime, scopeRef, scopeVersion]);
}
