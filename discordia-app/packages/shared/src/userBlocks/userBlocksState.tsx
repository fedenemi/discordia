import { useLiveRefresh } from '../live/LiveGatewayProvider';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import {
  asUserBlockError,
  UserBlockError,
  type UserBlock,
  type UserBlocksAdapter,
} from './userBlocks';

export type UserBlockTargetState = Readonly<{
  phase: 'idle' | 'loading' | 'pending' | 'ready' | 'error' | 'uncertain';
  blocked: boolean | null;
  error: string;
}>;

export type UserBlockListState = Readonly<{
  blocks: readonly UserBlock[];
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  nextCursor: string | null;
}>;

export type UserBlockChangeResult = Readonly<{
  confirmed: boolean;
  blocked: boolean | null;
}>;

/** Event that Users sends to the blocker's own sessions after a block or unblock. */
export const USER_BLOCKS_CHANGED = 'user.blocks.changed';

const idleTarget: UserBlockTargetState = {
  phase: 'idle',
  blocked: null,
  error: '',
};
const initialList: UserBlockListState = {
  blocks: [],
  loaded: false,
  loading: false,
  loadingMore: false,
  error: '',
  nextCursor: null,
};

type ContextValue = Readonly<{
  target(userId: string): UserBlockTargetState;
  inspect(userId: string): Promise<void>;
  change(userId: string, blocked: boolean): Promise<UserBlockChangeResult>;
  list: UserBlockListState;
  refreshList(): Promise<void>;
  loadMore(): Promise<void>;
}>;

const UserBlocksContext = createContext<ContextValue | undefined>(undefined);

function sessionKey(): string | null {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}\u0000${identity.sessionId}` : null;
}

const serverSessionKey = () => null;

/**
 * Retire block data and requests when the logical session changes while keeping
 * application children mounted. A keyed ancestor would discard the auth form and
 * its pending navigation as soon as Gateway activates a login or registration.
 * Token renewal keeps the same logical session and therefore retains this cache.
 */
export function UserBlocksProvider({
  adapter,
  children,
}: PropsWithChildren<{ adapter: UserBlocksAdapter }>) {
  const key = useSyncExternalStore(
    subscribeToSession,
    sessionKey,
    serverSessionKey,
  );
  return (
    <UserBlocksSession session={key} adapter={adapter}>
      {children}
    </UserBlocksSession>
  );
}

function UserBlocksSession({
  adapter,
  session,
  children,
}: PropsWithChildren<{ adapter: UserBlocksAdapter; session: string | null }>) {
  const active = Boolean(session);
  const operations = useMemo(
    () => ({
      mounted: { current: true },
      targetOperations: {
        current: new Map<
          string,
          {
            controller: AbortController;
            promise: Promise<UserBlockChangeResult | void>;
          }
        >(),
      },
      listOperation: { current: null as AbortController | null },
    }),
    [session, adapter],
  );
  const { mounted, targetOperations, listOperation } = operations;
  const [targets, setTargets] = useState<
    ReadonlyMap<string, UserBlockTargetState>
  >(() => new Map());
  const [list, setList] = useState(initialList);
  const listRef = useRef(list);
  listRef.current = list;
  // Reset before rendering descendants so another session never sees old data.
  const [owner, setOwner] = useState(operations);
  if (owner !== operations) {
    setOwner(operations);
    setTargets(new Map());
    setList(initialList);
  }
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const operation of targetOperations.current.values())
        operation.controller.abort();
      targetOperations.current.clear();
      listOperation.current?.abort();
      listOperation.current = null;
    };
  }, [mounted, targetOperations, listOperation]);

  const updateTarget = useCallback(
    (userId: string, value: UserBlockTargetState) => {
      if (!mounted.current) return;
      setTargets((previous) => new Map(previous).set(userId, value));
    },
    [mounted],
  );
  const markTargetPending = useCallback(
    (userId: string) => {
      if (!mounted.current) return;
      setTargets((previous) => {
        const current = previous.get(userId);
        return new Map(previous).set(userId, {
          phase: 'pending',
          blocked: current?.blocked ?? null,
          error: '',
        });
      });
    },
    [mounted],
  );

  const readList = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (!active || !mounted.current || listOperation.current) return;
      const controller = new AbortController();
      listOperation.current = controller;
      setList((previous) => ({
        ...previous,
        loading: !append,
        loadingMore: append,
        error: '',
      }));
      try {
        const page = await adapter.list(cursor, controller.signal);
        if (controller.signal.aborted || !mounted.current) return;
        const blocks = append
          ? [...listRef.current.blocks, ...page.blocks]
          : page.blocks;
        if (new Set(blocks.map(({ userId }) => userId)).size !== blocks.length)
          throw new UserBlockError('service_unavailable');
        setList({
          blocks,
          loaded: true,
          loading: false,
          loadingMore: false,
          error: '',
          nextCursor: page.nextCursor,
        });
        setTargets((previous) => {
          const next = new Map(previous);
          const completeIds = new Set(blocks.map(({ userId }) => userId));
          if (page.nextCursor === null)
            for (const [userId, state] of next)
              if (
                state.phase === 'ready' &&
                state.blocked === true &&
                !completeIds.has(userId)
              )
                next.set(userId, {
                  phase: 'ready',
                  blocked: false,
                  error: '',
                });
          for (const block of page.blocks)
            next.set(block.userId, {
              phase: 'ready',
              blocked: true,
              error: '',
            });
          return next;
        });
      } catch (failure) {
        if (controller.signal.aborted || !mounted.current) return;
        const error = asUserBlockError(failure);
        setList((previous) => ({
          ...previous,
          loading: false,
          loadingMore: false,
          error: error.message,
        }));
      } finally {
        if (listOperation.current === controller) listOperation.current = null;
      }
    },
    [active, adapter, mounted, listOperation],
  );

  const refreshList = useCallback(async () => {
    await readList(null, false);
  }, [readList]);

  const loadMore = useCallback(async () => {
    const cursor = listRef.current.nextCursor;
    if (cursor) await readList(cursor, true);
  }, [readList]);

  const inspect = useCallback(
    async (userId: string) => {
      if (!active || !mounted.current || targetOperations.current.has(userId))
        return;
      const controller = new AbortController();
      const promise = (async () => {
        updateTarget(userId, { phase: 'loading', blocked: null, error: '' });
        try {
          const blocked = await adapter.state(userId, controller.signal);
          if (!controller.signal.aborted)
            updateTarget(userId, { phase: 'ready', blocked, error: '' });
        } catch (failure) {
          if (controller.signal.aborted) return;
          const error = asUserBlockError(failure);
          updateTarget(userId, {
            phase: 'error',
            blocked: null,
            error: error.message,
          });
        }
      })();
      targetOperations.current.set(userId, { controller, promise });
      try {
        await promise;
      } finally {
        if (targetOperations.current.get(userId)?.controller === controller)
          targetOperations.current.delete(userId);
      }
    },
    [active, adapter, mounted, targetOperations, updateTarget],
  );

  const change = useCallback(
    (userId: string, desired: boolean): Promise<UserBlockChangeResult> => {
      const existing = targetOperations.current.get(userId)?.promise;
      if (existing)
        return existing.then(() => ({ confirmed: false, blocked: null }));
      if (!active || !mounted.current)
        return Promise.resolve({ confirmed: false, blocked: null });
      const controller = new AbortController();
      const promise = (async (): Promise<UserBlockChangeResult> => {
        markTargetPending(userId);
        let uncertain = false;
        try {
          if (desired) await adapter.block(userId, controller.signal);
          else await adapter.unblock(userId, controller.signal);
        } catch (failure) {
          if (controller.signal.aborted)
            return { confirmed: false, blocked: null };
          const error = asUserBlockError(failure, 'uncertain');
          if (error.code !== 'uncertain') {
            updateTarget(userId, {
              phase: 'error',
              blocked: null,
              error: error.message,
            });
            return { confirmed: false, blocked: null };
          }
          uncertain = true;
        }
        if (controller.signal.aborted)
          return { confirmed: false, blocked: null };
        try {
          const blocked = await adapter.state(userId, controller.signal);
          if (controller.signal.aborted)
            return { confirmed: false, blocked: null };
          updateTarget(userId, {
            phase: 'ready',
            blocked,
            error:
              blocked === desired
                ? ''
                : 'El estado cambió en otro dispositivo. Revisalo antes de continuar.',
          });
          listOperation.current?.abort();
          listOperation.current = null;
          setList(initialList);
          void refreshList();
          return { confirmed: true, blocked };
        } catch (failure) {
          if (controller.signal.aborted)
            return { confirmed: false, blocked: null };
          const error = asUserBlockError(
            failure,
            uncertain ? 'uncertain' : 'service_unavailable',
          );
          updateTarget(userId, {
            phase: 'uncertain',
            blocked: null,
            error:
              error.code === 'session_expired'
                ? error.message
                : new UserBlockError('uncertain').message,
          });
          return { confirmed: false, blocked: null };
        }
      })();
      targetOperations.current.set(userId, { controller, promise });
      const cleanup = () => {
        if (targetOperations.current.get(userId)?.controller === controller)
          targetOperations.current.delete(userId);
      };
      void promise.then(cleanup, cleanup);
      return promise;
    },
    [
      active,
      adapter,
      mounted,
      targetOperations,
      listOperation,
      markTargetPending,
      refreshList,
      updateTarget,
    ],
  );

  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  // Another session of this account blocked or unblocked someone. Re-read what
  // is on screen; a target with a mutation in flight keeps its own outcome.
  useLiveRefresh([USER_BLOCKS_CHANGED], () => {
    if (listRef.current.loaded) void refreshList();
    for (const [userId, state] of targetsRef.current)
      if (state.phase === 'ready') void inspect(userId);
  });

  const value = useMemo<ContextValue>(
    () => ({
      target: (userId) => targets.get(userId) ?? idleTarget,
      inspect,
      change,
      list,
      refreshList,
      loadMore,
    }),
    [change, inspect, list, loadMore, refreshList, targets],
  );
  return (
    <UserBlocksContext.Provider value={value}>
      {children}
    </UserBlocksContext.Provider>
  );
}

export function useOptionalUserBlocks() {
  return useContext(UserBlocksContext);
}

export function useUserBlock(userId: string) {
  const context = useContext(UserBlocksContext);
  if (!context) throw new Error('UserBlocksProvider is required');
  const { target, inspect, change } = context;
  // Reading a target publishes a new context value. Depend on the operations,
  // not that value, so an effect that inspects on open cannot trigger itself.
  return {
    ...target(userId),
    inspect: useCallback(() => inspect(userId), [inspect, userId]),
    block: useCallback(() => change(userId, true), [change, userId]),
    unblock: useCallback(() => change(userId, false), [change, userId]),
  };
}

export function useUserBlockList() {
  const context = useContext(UserBlocksContext);
  if (!context) throw new Error('UserBlocksProvider is required');
  useEffect(() => {
    if (!context.list.loaded && !context.list.loading && !context.list.error)
      void context.refreshList();
  }, [
    context.list.error,
    context.list.loaded,
    context.list.loading,
    context.refreshList,
  ]);
  return {
    ...context.list,
    refresh: context.refreshList,
    loadMore: context.loadMore,
  };
}

/** Names are optional presentation data. Missing or failed lookups retain the
 * authoritative user IDs so a block can always be found and reversed.
 */
async function readBlockedIdentities(
  reader: ProfileNamesReader,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<{
  names: ReadonlyMap<string, string>;
  avatars: ReadonlyMap<string, string | null>;
}> {
  if (reader.readSummaries) {
    const summaries = await reader.readSummaries(ids, signal);
    const names = new Map<string, string>();
    const avatars = new Map<string, string | null>();
    for (const [id, summary] of summaries) {
      names.set(id, summary.displayName);
      avatars.set(id, summary.avatarUrl);
    }
    return { names, avatars };
  }
  return { names: await reader(ids, signal), avatars: new Map() };
}

export function useUserBlockNames(
  blocks: readonly UserBlock[],
  reader?: ProfileNamesReader,
) {
  const key = JSON.stringify(blocks.map(({ userId }) => userId).sort());
  const login = useSyncExternalStore(
    subscribeToSession,
    sessionKey,
    serverSessionKey,
  );
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    names: ReadonlyMap<string, string>;
    avatars: ReadonlyMap<string, string | null>;
    loading: boolean;
    error: string;
  }>({
    key: '',
    names: new Map(),
    avatars: new Map(),
    loading: false,
    error: '',
  });
  useEffect(() => {
    if (!reader || !login || key === '[]') {
      setResult({
        key,
        names: new Map(),
        avatars: new Map(),
        loading: false,
        error: '',
      });
      return;
    }
    const controller = new AbortController();
    setResult((previous) => ({
      key,
      names: previous.key === key ? previous.names : new Map(),
      avatars: previous.key === key ? previous.avatars : new Map(),
      loading: true,
      error: '',
    }));
    void readBlockedIdentities(reader, JSON.parse(key), controller.signal).then(
      ({ names, avatars }) => {
        if (!controller.signal.aborted && sessionKey() === login)
          setResult({ key, names, avatars, loading: false, error: '' });
      },
      () => {
        if (!controller.signal.aborted && sessionKey() === login)
          setResult((previous) => ({
            ...previous,
            loading: false,
            error: 'No pudimos cargar algunos nombres.',
          }));
      },
    );
    return () => controller.abort();
  }, [key, login, reader, revision]);
  return {
    names: result.key === key ? result.names : new Map<string, string>(),
    avatars:
      result.key === key ? result.avatars : new Map<string, string | null>(),
    loading: result.key === key && result.loading,
    error: result.key === key ? result.error : '',
    retry: () => setRevision((value) => value + 1),
  };
}
