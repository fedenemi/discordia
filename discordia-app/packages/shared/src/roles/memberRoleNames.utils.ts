import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { ServerMemberRef } from './memberRoles';
import type { NameState } from './memberRoleNames.types';

export function emptyNameState(scopeVersion: number): NameState {
  return {
    scopeVersion,
    names: new Map(),
    memberUserIds: new Map(),
    loading: false,
  };
}

export function memberKey(members: readonly ServerMemberRef[]): string {
  return members
    .map(({ membershipId, userId }) => `${membershipId}\u0000${userId}`)
    .sort()
    .join('\u0001');
}

export function readResultName(
  result: Awaited<ReturnType<ProfileNamesReader>>,
  userId: string,
): string | undefined {
  if (!result || typeof result.get !== 'function')
    throw new Error('Invalid profile names result');
  const value = result.get(userId);
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > 100
  ) {
    throw new Error('Invalid profile name');
  }
  return value;
}

/** Read identity metadata once; legacy injected readers still resolve names.
 * Summaries share the same authenticated lookup and request cancellation.
 */
export async function readMemberProfiles(
  reader: ProfileNamesReader,
  ids: readonly string[],
  signal: AbortSignal,
) {
  if (reader.readSummaries) return reader.readSummaries(ids, signal);
  const names = await reader(ids, signal);
  return new Map(
    [...names].map(([id, displayName]) => [
      id,
      {
        displayName: readResultName(names, id) ?? displayName,
        avatarUrl: null,
      },
    ]),
  );
}
