import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  moderationError,
  ModerationError,
  type ModerationMember,
  type ModerationPage,
  type CurrentMemberMute,
} from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type MemberState = Readonly<{
  scope: ModerationScope;
  members: readonly ModerationMember[];
  loaded: boolean;
  loading: boolean;
  stale: boolean;
  namesError: boolean;
  accessVersion: string | null;
  nextCursor: string | null;
  error?: ModerationError;
}>;
function empty(scope: ModerationScope): MemberState {
  return {
    scope,
    members: [],
    loaded: false,
    loading: false,
    stale: false,
    namesError: false,
    accessVersion: null,
    nextCursor: null,
  };
}
function appendPage(
  previous: MemberState,
  page: ModerationPage,
  cursor: string | null,
): readonly ModerationMember[] {
  if (cursor === null) return page.members;
  if (previous.accessVersion !== page.accessVersion)
    throw new ModerationError('conflict');
  const ids = new Set(previous.members.map((member) => member.membershipId));
  const users = new Set(previous.members.map((member) => member.userId));
  if (
    page.members.some(
      (member) => ids.has(member.membershipId) || users.has(member.userId),
    ) ||
    page.nextCursor === cursor
  )
    throw new ModerationError('invalid_cursor');
  return [...previous.members, ...page.members];
}
/** Own current bounded membership observations and Users name enrichment. A page
 * conflict invalidates the collected roster. Transient read failures retain it
 * as stale; denied reads clear it. Name failure never substitutes an identity for
 * the required visible name, and only unnamed rows lose selection availability.
 */
export function useModerationMembers(
  scope: ModerationScope,
  ref: ScopeRef,
  accessLost: () => void,
) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const active = useRef<AbortController | null>(null);
  const update = useCallback(
    (change: (value: MemberState) => MemberState) => {
      if (!currentModerationScope(scope, ref)) return;
      setStored((previous) =>
        change(previous.scope === scope ? previous : empty(scope)),
      );
    },
    [ref, scope],
  );
  const read = useMemberRead(scope, ref, active, stateRef, update, accessLost);
  useEffect(() => {
    if (scope.enabled && scope.sessionKey) void read(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [read, scope]);
  const refresh = useCallback(() => read(null), [read]);
  useLiveRefresh(
    [
      'server.member.joined',
      'server.member.removed',
      'server.member.roles_updated',
    ],
    () => void refresh(),
    scope.serverId,
  );
  const loadMore = useCallback(() => {
    if (!state.loading && state.nextCursor) void read(state.nextCursor);
  }, [read, state.loading, state.nextCursor]);
  const retryNames = useNameRetry(scope, ref, stateRef, active, update);
  return {
    ...state,
    refresh,
    loadMore,
    retryNames,
    ...useMemberMutations(update),
  };
}

/** Ban observes user-wide exclusion; kick observes one removed incarnation.
 * Sharing the roster owner preserves scope retirement and leaves a later rejoin
 * intact when an old kick acknowledgement arrives after a fresh observation.
 */
function useMemberMutations(
  update: (change: (value: MemberState) => MemberState) => void,
) {
  const remove = useCallback(
    (userId: string, membershipId?: string) =>
      update((previous) => ({
        ...previous,
        members: previous.members.filter((member) =>
          membershipId
            ? member.membershipId !== membershipId
            : member.userId !== userId,
        ),
        nextCursor: null,
      })),
    [update],
  );
  const replaceMute = useCallback(
    (membershipId: string, currentMute: CurrentMemberMute | null) =>
      update((previous) => ({
        ...previous,
        members: previous.members.map((member) =>
          member.membershipId === membershipId
            ? { ...member, currentMute }
            : member,
        ),
      })),
    [update],
  );
  return { remove, replaceMute };
}

type Active = { current: AbortController | null };
type StateRef = { current: MemberState };
type Update = (change: (value: MemberState) => MemberState) => void;
function useMemberRead(
  scope: ModerationScope,
  ref: ScopeRef,
  active: Active,
  state: StateRef,
  update: Update,
  accessLost: () => void,
) {
  return useCallback(
    async (cursor: string | null) => {
      if (!currentModerationScope(scope, ref)) return;
      if (cursor !== null && active.current) return;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const previous = state.current;
      const current = () =>
        currentModerationScope(scope, ref) &&
        active.current === controller &&
        !controller.signal.aborted;
      update((value) => ({ ...value, loading: true, error: undefined }));
      try {
        const page = await scope.adapter.list(
          scope.serverId,
          cursor,
          controller.signal,
        );
        const members = appendPage(previous, page, cursor);
        if (!current()) return;
        const enriched = await namesFor(scope, page.members, controller.signal);
        if (!current()) return;
        update(() =>
          loadedPage(
            scope,
            page,
            members,
            enriched,
            cursor !== null && previous.namesError,
          ),
        );
      } catch (failure) {
        if (!current()) return;
        recordReadFailure(scope, update, accessLost, failure);
      } finally {
        if (active.current === controller) active.current = null;
      }
    },
    [accessLost, active, ref, scope, state, update],
  );
}

function loadedPage(
  scope: ModerationScope,
  page: ModerationPage,
  members: readonly ModerationMember[],
  enriched: Awaited<ReturnType<typeof namesFor>>,
  previousNamesError: boolean,
): MemberState {
  const pageNames = new Map(
    enriched.members.map((member) => [member.membershipId, member]),
  );
  return {
    scope,
    loaded: true,
    loading: false,
    stale: false,
    members: members.map(
      (member) => pageNames.get(member.membershipId) ?? member,
    ),
    accessVersion: page.accessVersion,
    nextCursor: page.nextCursor,
    namesError: enriched.failed || previousNamesError,
  };
}

/** Invalid cursor/version observations must discard accumulated pages; safe
 * transient failures keep visible rows stale until an explicit fresh read.
 */
function recordReadFailure(
  scope: ModerationScope,
  update: Update,
  accessLost: () => void,
  failure: unknown,
) {
  const error = moderationError(failure);
  const denied = ['forbidden', 'unavailable', 'session_expired'].includes(
    error.code,
  );
  const invalid = denied || ['conflict', 'invalid_cursor'].includes(error.code);
  update((value) => ({
    ...(invalid ? empty(scope) : value),
    loading: false,
    stale: !invalid && value.loaded,
    error,
  }));
  if (denied) accessLost();
}

async function namesFor(
  scope: ModerationScope,
  members: readonly ModerationMember[],
  signal: AbortSignal,
) {
  try {
    const names = await scope.adapter.names(
      members.map((member) => member.userId),
      signal,
    );
    return {
      members: members.map((member) => ({
        ...member,
        displayName: names.get(member.userId),
      })),
      failed: members.some((member) => !names.has(member.userId)),
    };
  } catch {
    return { members, failed: true };
  }
}
function useNameRetry(
  scope: ModerationScope,
  ref: ScopeRef,
  state: StateRef,
  active: Active,
  update: Update,
) {
  return useCallback(async () => {
    if (!currentModerationScope(scope, ref) || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const members = state.current.members;
    update((value) => ({ ...value, loading: true }));
    try {
      const result = await namesFor(scope, members, controller.signal);
      if (currentModerationScope(scope, ref) && !controller.signal.aborted)
        update((value) => ({
          ...value,
          members: result.members,
          namesError: result.failed,
          loading: false,
        }));
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, [active, ref, scope, state, update]);
}
