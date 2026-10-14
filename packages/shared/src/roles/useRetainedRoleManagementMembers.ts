import { useState } from 'react';
import { useRoleManagementMembers } from './memberRoleHooks';
import type { ServerMemberRef } from './memberRoles';

type Roster = ReturnType<typeof useRoleManagementMembers>;
type Snapshot = Readonly<{
  sourceMembers: readonly ServerMemberRef[];
  sourceError?: string;
  sourceComplete: boolean;
  members: readonly ServerMemberRef[];
}>;

const accessErrors = new Set([
  'session_expired',
  'forbidden',
  'unavailable',
  'version_conflict',
  'invalid_cursor',
  'unexpected_response',
]);

function retainedMembers(previous: readonly ServerMemberRef[], roster: Roster) {
  if (roster.complete) return [...roster.members];
  const currentMemberships = new Map(
    roster.members.map((member) => [member.userId, member.membershipId]),
  );
  const merged = new Map(
    previous
      .filter((member) => {
        const current = currentMemberships.get(member.userId);
        return current === undefined || current === member.membershipId;
      })
      .map((member) => [member.membershipId, member]),
  );
  for (const member of roster.members) merged.set(member.membershipId, member);
  return [...merged.values()];
}

function nextSnapshot(previous: Snapshot, roster: Roster): Snapshot {
  const error = roster.error?.code;
  const losesAccess = accessErrors.has(error ?? '');
  if (losesAccess || !roster.loaded || roster.loading || roster.loadingMore) {
    return {
      sourceMembers: roster.members,
      sourceError: error,
      sourceComplete: roster.complete,
      members: losesAccess ? [] : previous.members,
    };
  }
  return {
    sourceMembers: roster.members,
    sourceError: error,
    sourceComplete: roster.complete,
    members: retainedMembers(previous.members, roster),
  };
}

/** Retain unrelated identities omitted from partial page chains, since omission
 * cannot prove departure. An observed new membership for the same user does
 * prove replacement: retire the old incarnation so selection and scoped reads
 * cannot keep targeting it. Complete reads replace the retained roster.
 *
 * The panel owns this hook's lifetime and remounts it when server, adapter,
 * reader, or logical login changes. Retained rows are observations, not a lease
 * on membership or permission; Servers reauthorizes every command.
 */
export function useRetainedRoleManagementMembers(
  roster: Roster,
): readonly ServerMemberRef[] {
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({
    sourceMembers: roster.members,
    sourceError: roster.error?.code,
    sourceComplete: roster.complete,
    members: roster.members,
  }));
  if (
    snapshot.sourceMembers !== roster.members ||
    snapshot.sourceError !== roster.error?.code ||
    snapshot.sourceComplete !== roster.complete
  ) {
    setSnapshot((previous) => nextSnapshot(previous, roster));
  }
  return accessErrors.has(roster.error?.code ?? '') ? [] : snapshot.members;
}
