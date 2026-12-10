import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { subscribeToProfileRefresh } from '../profile/profileRefresh';
import { readMemberProfiles } from './memberRoleNames.utils';
import type {
  ProfileSummary,
  ProfileNamesReader,
} from '../profile/gatewayProfileNames';
import type { RoleMember, RoleMembersAdapter, RolesAdapter } from './roles';
import { useRoleMembers } from './useRoleMembers';

/** Users names enrich an assignment without replacing its membership identity. */
export type NamedRoleMember = RoleMember &
  Readonly<{
    displayName?: string;
    avatarUrl?: string | null;
    customStatus?: string;
  }>;

export type NamedRoleMembersState = Omit<
  ReturnType<typeof useRoleMembers>,
  'members'
> &
  Readonly<{
    members: readonly NamedRoleMember[];
    namesLoading: boolean;
    /** Safe presentation feedback; never the reader's raw exception message. */
    namesError: string | undefined;
    retryNames(): Promise<void>;
  }>;

type NamedScope = Readonly<{
  serverId: string;
  roleId: string | null;
  membersAdapter: RolesAdapter & RoleMembersAdapter;
  namesReader: ProfileNamesReader;
  sessionKey: string | null;
  membershipVersion: number;
  nameVersion: number;
}>;
type NamedScopeRef = { current: NamedScope };
type NameRequest = Readonly<{
  userIds: readonly string[];
  sessionKey: string;
  controller: AbortController;
}>;
type NameCache = {
  version: number;
  names: Map<string, ProfileSummary>;
  attempted: Set<string>;
  failed: Set<string>;
  requests: Set<NameRequest>;
  retryPromise?: Promise<void>;
};
type NameView = Readonly<{
  version: number;
  names: ReadonlyMap<string, ProfileSummary>;
  namesLoading: boolean;
  namesError?: string;
}>;
type SuccessfulPage = Readonly<{
  sequence: number;
  nameVersion: number;
  serverId: string;
  roleId: string;
  cursor: string | null;
}>;
type PageObserver = {
  requestId: number;
  activeRequestId: number;
  sequence: number;
  listingVersion: number;
  lastSuccess?: SuccessfulPage;
};
type NameLookupContext = Readonly<{
  scopeRef: NamedScopeRef;
  cacheRef: { current: NameCache };
  membership: ReturnType<typeof useRoleMembers>;
  namesReader: ProfileNamesReader;
  publish(cache: NameCache): void;
}>;

const getSessionSnapshot = () => getActiveSession();
const getServerSessionSnapshot = () => undefined;
const namesUnavailableMessage = 'No se pudieron cargar los nombres. Reintenta.';

function sessionKey(identity: { userId: string; sessionId: string }): string {
  return `${identity.userId}\u0000${identity.sessionId}`;
}

function activeSessionKey(): string | null {
  const session = getActiveSession();
  return session ? sessionKey(session.identity) : null;
}

function emptyNameCache(version: number): NameCache {
  return {
    version,
    names: new Map(),
    attempted: new Set(),
    failed: new Set(),
    requests: new Set(),
  };
}

function nameView(cache: NameCache): NameView {
  return {
    version: cache.version,
    names: new Map(cache.names),
    namesLoading: cache.requests.size > 0,
    ...(cache.failed.size > 0 ? { namesError: namesUnavailableMessage } : {}),
  };
}

function abortNameRequests(cache: NameCache): void {
  for (const request of cache.requests) request.controller.abort();
  cache.requests.clear();
  cache.retryPromise = undefined;
}

function resetNameCache(cache: NameCache): void {
  abortNameRequests(cache);
  cache.names.clear();
  cache.attempted.clear();
  cache.failed.clear();
}

function uniqueIds(members: readonly RoleMember[]): string[] {
  return [...new Set(members.map((member) => member.userId))];
}

function useNamedScope(
  serverId: string,
  roleId: string | null,
  membersAdapter: RolesAdapter & RoleMembersAdapter,
  namesReader: ProfileNamesReader,
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getServerSessionSnapshot,
  );
  const currentSessionKey = session ? sessionKey(session.identity) : null;
  const scopeRef = useRef<NamedScope>({
    serverId,
    roleId,
    membersAdapter,
    namesReader,
    sessionKey: currentSessionKey,
    membershipVersion: 0,
    nameVersion: 0,
  });
  const previous = scopeRef.current;
  const membershipChanged =
    previous.serverId !== serverId ||
    previous.roleId !== roleId ||
    previous.membersAdapter !== membersAdapter ||
    previous.sessionKey !== currentSessionKey;
  const readerChanged = previous.namesReader !== namesReader;
  if (membershipChanged || readerChanged) {
    scopeRef.current = {
      serverId,
      roleId,
      membersAdapter,
      namesReader,
      sessionKey: currentSessionKey,
      membershipVersion:
        previous.membershipVersion + (membershipChanged ? 1 : 0),
      nameVersion: previous.nameVersion + 1,
    };
  }
  return { scopeRef, version: scopeRef.current.nameVersion };
}

function observeMemberPages(
  scopeRef: NamedScopeRef,
  membersAdapter: RolesAdapter & RoleMembersAdapter,
  observerRef: { current: PageObserver },
): RoleMembersAdapter {
  return {
    async listMembers(serverId, roleId, cursor, signal) {
      const observer = observerRef.current;
      const requestId = ++observer.requestId;
      observer.activeRequestId = requestId;
      const startingScope = scopeRef.current;
      try {
        const page = await membersAdapter.listMembers(
          serverId,
          roleId,
          cursor,
          signal,
        );
        const current = scopeRef.current;
        if (
          !signal.aborted &&
          observer.activeRequestId === requestId &&
          current.membershipVersion === startingScope.membershipVersion &&
          current.serverId === serverId &&
          current.roleId === roleId &&
          current.membersAdapter === membersAdapter &&
          current.sessionKey === startingScope.sessionKey &&
          current.sessionKey !== null &&
          activeSessionKey() === current.sessionKey
        ) {
          if (cursor === null) observer.listingVersion += 1;
          observer.lastSuccess = {
            sequence: ++observer.sequence,
            nameVersion: current.nameVersion,
            serverId,
            roleId,
            cursor,
          };
        }
        return page;
      } finally {
        if (observer.activeRequestId === requestId) {
          observer.activeRequestId = 0;
        }
      }
    },
  };
}

function useObservedMemberPages(
  scopeRef: NamedScopeRef,
  membersAdapter: RolesAdapter & RoleMembersAdapter,
) {
  const observerRef = useRef<PageObserver>({
    requestId: 0,
    activeRequestId: 0,
    sequence: 0,
    listingVersion: 0,
  });
  const adapter = useMemo(
    () => observeMemberPages(scopeRef, membersAdapter, observerRef),
    [membersAdapter, scopeRef],
  );
  return { adapter, observerRef };
}

function useNameCache(version: number) {
  const cacheRef = useRef<NameCache>(emptyNameCache(version));
  if (cacheRef.current.version !== version) {
    cacheRef.current = emptyNameCache(version);
  }
  const cache = cacheRef.current;
  const [storedView, setStoredView] = useState(() => nameView(cache));
  const view = storedView.version === version ? storedView : nameView(cache);
  const publish = useCallback((target: NameCache) => {
    if (
      cacheRef.current === target &&
      target.version === cacheRef.current.version
    ) {
      setStoredView(nameView(target));
    }
  }, []);
  useEffect(() => {
    const owned = cache;
    return () => abortNameRequests(owned);
  }, [cache]);
  return { cache, cacheRef, view, publish };
}

function eligibleNameIds(
  cache: NameCache,
  members: readonly RoleMember[],
  requestedIds: readonly string[],
  retry: boolean,
): string[] {
  const authorized = new Set(members.map((member) => member.userId));
  const inFlight = new Set(
    [...cache.requests].flatMap((request) => request.userIds),
  );
  return [...new Set(requestedIds)].filter(
    (id) =>
      authorized.has(id) &&
      !inFlight.has(id) &&
      (retry || !cache.attempted.has(id)),
  );
}

function isCurrentRequest(
  context: NameLookupContext,
  cache: NameCache,
  request: NameRequest,
): boolean {
  return (
    !request.controller.signal.aborted &&
    context.cacheRef.current === cache &&
    context.scopeRef.current.nameVersion === cache.version &&
    activeSessionKey() === request.sessionKey
  );
}

async function resolveNameRequest(
  context: NameLookupContext,
  cache: NameCache,
  request: NameRequest,
): Promise<void> {
  try {
    const resolved = await readMemberProfiles(
      context.namesReader,
      request.userIds,
      request.controller.signal,
    );
    if (!isCurrentRequest(context, cache, request)) return;
    const requested = new Set(request.userIds);
    for (const [id, name] of resolved) {
      if (requested.has(id)) cache.names.set(id, name);
    }
    for (const id of request.userIds) cache.failed.delete(id);
  } catch {
    if (isCurrentRequest(context, cache, request)) {
      for (const id of request.userIds) cache.failed.add(id);
    }
  } finally {
    cache.requests.delete(request);
    context.publish(cache);
  }
}

function startNameLookup(
  context: NameLookupContext,
  requestedIds: readonly string[],
  retry: boolean,
): Promise<void> {
  const { scopeRef, membership, cacheRef } = context;
  const cache = cacheRef.current;
  const session = scopeRef.current.sessionKey;
  if (
    scopeRef.current.roleId === null ||
    !membership.loaded ||
    session === null ||
    activeSessionKey() !== session
  ) {
    return Promise.resolve();
  }
  const ids = eligibleNameIds(cache, membership.members, requestedIds, retry);
  if (ids.length === 0) return Promise.resolve();
  for (const id of ids) cache.attempted.add(id);
  const request: NameRequest = {
    userIds: ids,
    sessionKey: session,
    controller: new AbortController(),
  };
  cache.requests.add(request);
  context.publish(cache);
  return resolveNameRequest(context, cache, request);
}

function useNameLookup(
  scopeRef: NamedScopeRef,
  cacheRef: { current: NameCache },
  membership: ReturnType<typeof useRoleMembers>,
  namesReader: ProfileNamesReader,
  publish: (cache: NameCache) => void,
) {
  const context: NameLookupContext = {
    scopeRef,
    cacheRef,
    membership,
    namesReader,
    publish,
  };
  return useCallback(
    (requestedIds: readonly string[], retry: boolean) =>
      startNameLookup(context, requestedIds, retry),
    [
      cacheRef,
      membership.loaded,
      membership.members,
      namesReader,
      publish,
      scopeRef,
    ],
  );
}

function clearProtectedNames(
  cache: NameCache,
  publish: (cache: NameCache) => void,
) {
  resetNameCache(cache);
  publish(cache);
}

function handleTerminalMemberFailure(
  errorCode: string | undefined,
  cache: NameCache,
  observerRef: { current: PageObserver },
  scopeRef: NamedScopeRef,
  namesReader: ProfileNamesReader,
  readerRef: { current: ProfileNamesReader },
  handledPageRef: { current: { version: number; sequence: number } },
  publish: (cache: NameCache) => void,
): boolean {
  if (
    !['forbidden', 'unavailable', 'session_expired'].includes(errorCode ?? '')
  )
    return false;
  clearProtectedNames(cache, publish);
  const page = observerRef.current.lastSuccess;
  const version = scopeRef.current.nameVersion;
  handledPageRef.current = {
    version,
    sequence: page?.nameVersion === version ? page.sequence : 0,
  };
  readerRef.current = namesReader;
  return true;
}

function consumeSuccessfulMemberPage(
  members: readonly RoleMember[],
  cache: NameCache,
  observerRef: { current: PageObserver },
  scopeRef: NamedScopeRef,
  handledPageRef: { current: { version: number; sequence: number } },
  publish: (cache: NameCache) => void,
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): boolean {
  const page = observerRef.current.lastSuccess;
  const version = scopeRef.current.nameVersion;
  const handledSequence =
    handledPageRef.current.version === version
      ? handledPageRef.current.sequence
      : 0;
  if (
    !page ||
    page.nameVersion !== version ||
    page.serverId !== scopeRef.current.serverId ||
    page.roleId !== scopeRef.current.roleId ||
    page.sequence <= handledSequence
  ) {
    return false;
  }
  handledPageRef.current = { version, sequence: page.sequence };
  if (page.cursor === null) clearProtectedNames(cache, publish);
  void lookup(uniqueIds(members), false);
  return true;
}

function handleReaderReplacement(
  loaded: boolean,
  members: readonly RoleMember[],
  cache: NameCache,
  scopeRef: NamedScopeRef,
  namesReader: ProfileNamesReader,
  readerRef: { current: ProfileNamesReader },
  publish: (cache: NameCache) => void,
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): void {
  const readerChanged = readerRef.current !== namesReader;
  readerRef.current = namesReader;
  if (!readerChanged || !loaded || scopeRef.current.roleId === null) return;
  clearProtectedNames(cache, publish);
  void lookup(uniqueIds(members), false);
}

function handleNameLifecycle(
  members: readonly RoleMember[],
  loaded: boolean,
  errorCode: string | undefined,
  cache: NameCache,
  observerRef: { current: PageObserver },
  scopeRef: NamedScopeRef,
  namesReader: ProfileNamesReader,
  readerRef: { current: ProfileNamesReader },
  handledPageRef: { current: { version: number; sequence: number } },
  publish: (cache: NameCache) => void,
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): void {
  if (
    handleTerminalMemberFailure(
      errorCode,
      cache,
      observerRef,
      scopeRef,
      namesReader,
      readerRef,
      handledPageRef,
      publish,
    )
  )
    return;
  if (
    consumeSuccessfulMemberPage(
      members,
      cache,
      observerRef,
      scopeRef,
      handledPageRef,
      publish,
      lookup,
    )
  )
    return;
  handleReaderReplacement(
    loaded,
    members,
    cache,
    scopeRef,
    namesReader,
    readerRef,
    publish,
    lookup,
  );
}

function useNameLifecycle(
  version: number,
  scopeRef: NamedScopeRef,
  cache: NameCache,
  observerRef: { current: PageObserver },
  membership: ReturnType<typeof useRoleMembers>,
  namesReader: ProfileNamesReader,
  publish: (cache: NameCache) => void,
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): void {
  const readerRef = useRef(namesReader);
  const handledPageRef = useRef({ version, sequence: 0 });
  const members = membership.members;
  const loaded = membership.loaded;
  const errorCode = membership.error?.code;
  useEffect(() => {
    handleNameLifecycle(
      members,
      loaded,
      errorCode,
      cache,
      observerRef,
      scopeRef,
      namesReader,
      readerRef,
      handledPageRef,
      publish,
      lookup,
    );
  }, [
    cache,
    lookup,
    members,
    loaded,
    errorCode,
    namesReader,
    observerRef,
    publish,
    scopeRef,
    version,
  ]);
}

function useRetryNames(
  scopeRef: NamedScopeRef,
  cacheRef: { current: NameCache },
  observerRef: { current: PageObserver },
  membership: ReturnType<typeof useRoleMembers>,
  membershipRef: { current: ReturnType<typeof useRoleMembers> },
  mountedRef: { current: boolean },
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
) {
  const currentScope = scopeRef.current;
  const currentCache = cacheRef.current;
  const currentMembers = membership.members;
  const currentLoaded = membership.loaded;
  const currentListingVersion = observerRef.current.listingVersion;
  const snapshot = useMemo(
    () => ({
      scope: currentScope,
      cache: currentCache,
      members: currentMembers,
      loaded: currentLoaded,
      listingVersion: currentListingVersion,
      scopeRef,
      cacheRef,
      observerRef,
      membershipRef,
      mountedRef,
    }),
    [
      currentScope,
      currentCache,
      currentMembers,
      currentLoaded,
      currentListingVersion,
      scopeRef,
      cacheRef,
      observerRef,
      membershipRef,
      mountedRef,
    ],
  );
  return useCallback(() => runNameRetry(snapshot, lookup), [snapshot, lookup]);
}

function runNameRetry(
  snapshot: {
    scope: NamedScope;
    cache: NameCache;
    members: readonly RoleMember[];
    loaded: boolean;
    listingVersion: number;
    scopeRef: NamedScopeRef;
    cacheRef: { current: NameCache };
    observerRef: { current: PageObserver };
    membershipRef: { current: ReturnType<typeof useRoleMembers> };
    mountedRef: { current: boolean };
  },
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): Promise<void> {
  const current = snapshot.scopeRef.current;
  if (
    !snapshot.mountedRef.current ||
    current.membershipVersion !== snapshot.scope.membershipVersion ||
    current.nameVersion !== snapshot.scope.nameVersion ||
    snapshot.cacheRef.current !== snapshot.cache ||
    snapshot.observerRef.current.listingVersion !== snapshot.listingVersion ||
    snapshot.membershipRef.current.members !== snapshot.members ||
    snapshot.membershipRef.current.loaded !== snapshot.loaded ||
    current.roleId === null ||
    !snapshot.loaded ||
    current.sessionKey === null ||
    activeSessionKey() !== current.sessionKey
  ) {
    return Promise.resolve();
  }
  return serializeNameRetry(snapshot.cache, snapshot.members, lookup);
}

function serializeNameRetry(
  cache: NameCache,
  members: readonly RoleMember[],
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
): Promise<void> {
  if (cache.retryPromise) return cache.retryPromise;
  const unresolved = uniqueIds(members).filter((id) => !cache.names.has(id));
  let serialized: Promise<void>;
  serialized = lookup(unresolved, true).finally(() => {
    if (cache.retryPromise === serialized) cache.retryPromise = undefined;
  });
  cache.retryPromise = serialized;
  return serialized;
}

function useMountedRef() {
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return mountedRef;
}

function enrichNames(
  members: readonly RoleMember[],
  names: ReadonlyMap<string, ProfileSummary>,
): readonly NamedRoleMember[] {
  return members.map((member) => {
    const profile = names.get(member.userId);
    return profile === undefined
      ? member
      : {
          ...member,
          displayName: profile.displayName,
          ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
          ...(profile.customStatus !== undefined
            ? { customStatus: profile.customStatus }
            : {}),
        };
  });
}

/**
 * Add Users-owned names only after Servers has returned authorized assignments.
 * The two reads remain independent: membership pages are not a snapshot, and a
 * missing profile or failed name request never removes an assignment. Names and
 * pending work live only for one server, role, adapter, reader, and logical
 * login; token renewal within that login keeps the observation. A successful
 * first-page refresh replaces names and cancels older lookups, while a failed
 * transient refresh leaves the existing named rows available as stale data.
 */
export function useNamedRoleMembers(
  serverId: string,
  roleId: string | null,
  membersAdapter: RolesAdapter & RoleMembersAdapter,
  namesReader: ProfileNamesReader,
): NamedRoleMembersState {
  const scope = useNamedScope(serverId, roleId, membersAdapter, namesReader);
  const observed = useObservedMemberPages(scope.scopeRef, membersAdapter);
  const membership = useRoleMembers(serverId, roleId, observed.adapter);
  const membershipRef = useRef(membership);
  membershipRef.current = membership;
  const mountedRef = useMountedRef();
  const names = useNameCache(scope.version);
  const lookup = useNameLookup(
    scope.scopeRef,
    names.cacheRef,
    membership,
    namesReader,
    names.publish,
  );
  useNameLifecycle(
    scope.version,
    scope.scopeRef,
    names.cache,
    observed.observerRef,
    membership,
    namesReader,
    names.publish,
    lookup,
  );
  useProfileNameRefresh(names, lookup, membership.members);
  const retryNames = useRetryNames(
    scope.scopeRef,
    names.cacheRef,
    observed.observerRef,
    membership,
    membershipRef,
    mountedRef,
    lookup,
  );
  return {
    ...membership,
    members: enrichNames(membership.members, names.view.names),
    namesLoading: names.view.namesLoading,
    namesError: names.view.namesError,
    retryNames,
  };
}

function useProfileNameRefresh(
  names: ReturnType<typeof useNameCache>,
  lookup: (ids: readonly string[], retry: boolean) => Promise<void>,
  members: readonly RoleMember[],
) {
  useEffect(
    () =>
      subscribeToProfileRefresh(() => {
        clearProtectedNames(names.cache, names.publish);
        void lookup(uniqueIds(members), false);
      }),
    [names.cache, names.publish, lookup, members],
  );
}
