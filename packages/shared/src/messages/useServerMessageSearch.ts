import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { RefreshSessionHandler } from '../auth/gatewayLogin';
import {
  MessageSearchError,
  normalizeMessageSearch,
  type MessageSearchCriteria,
  type MessageSearchItem,
  type MessageSearchPage,
  type MessageSearchReader,
} from './messageSearch';

function sessionKey() {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : null;
}
type State = {
  text: string;
  authorId: string;
  items: readonly MessageSearchItem[];
  criteria?: MessageSearchCriteria;
  cursor: string | null;
  loading: boolean;
  loaded: boolean;
  loadingMore: boolean;
  error?: MessageSearchError;
  failedCursor?: string;
  recovering: boolean;
};
const empty = (): State => ({
  text: '',
  authorId: '',
  items: [],
  cursor: null,
  loading: false,
  loaded: false,
  loadingMore: false,
  recovering: false,
});
type Scope = {
  serverId: string;
  login: string | null;
  generation: number;
  active?: AbortController;
  alive: boolean;
};
type Context = {
  scope: Scope;
  reader: MessageSearchReader;
  current: { current: Scope };
  update: (change: (value: State) => State) => void;
};

/** Token rotation preserves the logical login. Scope changes mask old content
 * during render, before effect cleanup cancels the retired network request.
 */
function useSearchScope(
  serverId: string,
  reader: MessageSearchReader,
  visibilityKey: string,
) {
  const login = useSyncExternalStore(
    subscribeToSession,
    sessionKey,
    () => null,
  );
  const scope = useMemo<Scope>(
    () => ({ serverId, login, generation: 0, alive: true }),
    [serverId, login, reader, visibilityKey],
  );
  const current = useRef(scope);
  current.current = scope;
  useEffect(() => {
    scope.alive = true;
    return () => {
      scope.alive = false;
      retire(scope);
    };
  }, [scope]);
  return { scope, current };
}

/** Fence queued React updates as well as response callbacks. An edit between a
 * response and a deferred state commit must not republish the retired results.
 */
function useSearchState(scope: Scope, current: { current: Scope }) {
  const [stored, store] = useState({ scope, state: empty() });
  const update = (change: (value: State) => State) => {
    const generation = scope.generation;
    store((previous) =>
      isCurrent(scope, current, generation)
        ? {
            scope,
            state: change(previous.scope === scope ? previous.state : empty()),
          }
        : previous,
    );
  };
  return { state: stored.scope === scope ? stored.state : empty(), update };
}

/** One search owns its filters, explicit pagination and recovery. Pages are
 * observations rather than a live history subscription. No retry is automatic.
 */
export function useServerMessageSearch(
  serverId: string,
  reader: MessageSearchReader,
  visibilityKey: string,
  refreshSession?: RefreshSessionHandler,
) {
  const { scope, current } = useSearchScope(serverId, reader, visibilityKey);
  const { state, update } = useSearchState(scope, current);
  const context = { scope, current, reader, update };
  return {
    ...state,
    setText: (value: string) => edit(context, 'text', value),
    setAuthorId: (value: string) => edit(context, 'authorId', value),
    search: () => runSearch(context, state),
    loadMore: () =>
      state.cursor &&
      !state.loading &&
      !state.loadingMore &&
      runSearch(context, state, state.cursor),
    retry: () => runSearch(context, state, state.failedCursor),
    recover: () => recoverSession(context, state, refreshSession),
    canRecover: Boolean(refreshSession),
  };
}

function retire(scope: Scope) {
  scope.active?.abort();
  scope.generation++;
}
function isCurrent(
  scope: Scope,
  current: { current: Scope },
  generation: number,
) {
  return (
    scope.alive &&
    current.current === scope &&
    scope.generation === generation &&
    scope.login === sessionKey()
  );
}
function edit(context: Context, field: 'text' | 'authorId', value: string) {
  retire(context.scope);
  context.update((previous) => ({
    ...empty(),
    text: previous.text,
    authorId: previous.authorId,
    [field]: value,
  }));
}

/** Session storage and terminal logout remain with the existing session owner.
 * Recovery clears no newer login and requires an explicit fresh search afterward.
 */
async function recoverSession(
  context: Context,
  state: State,
  refresh?: RefreshSessionHandler,
) {
  if (
    !refresh ||
    state.recovering ||
    !isCurrent(context.scope, context.current, context.scope.generation)
  )
    return;
  retire(context.scope);
  const generation = context.scope.generation;
  context.update((previous) => ({ ...previous, recovering: true }));
  try {
    await refresh();
  } catch {
    /* Existing session owner determines whether this login can continue. */
  } finally {
    if (isCurrent(context.scope, context.current, generation))
      context.update((previous) => ({ ...previous, recovering: false }));
  }
}

/** New criteria invalidate the old continuation; each page uses an opaque cursor
 * and a cancellable request. Generation fencing also covers non-cooperative adapters.
 */
async function runSearch(context: Context, state: State, cursor?: string) {
  const { scope, reader, current, update } = context;
  if (!isCurrent(scope, current, scope.generation)) return;
  retire(scope);
  const generation = scope.generation;
  let criteria: MessageSearchCriteria;
  try {
    criteria = normalizeMessageSearch(state.text, state.authorId);
  } catch {
    update((previous) => ({
      ...previous,
      error: new MessageSearchError('invalid'),
    }));
    return;
  }
  const controller = new AbortController();
  scope.active = controller;
  update((previous) => startPage(previous, criteria, cursor));
  try {
    const page = await reader({
      ...criteria,
      serverId: scope.serverId,
      cursor,
      limit: 50,
      signal: controller.signal,
    });
    if (isCurrent(scope, current, generation) && !controller.signal.aborted)
      update((previous) => mergePage(previous, page, cursor));
  } catch (failure) {
    if (isCurrent(scope, current, generation) && !controller.signal.aborted)
      update((previous) => failedPage(previous, failure, cursor));
  }
}

function startPage(
  state: State,
  criteria: MessageSearchCriteria,
  cursor?: string,
): State {
  return {
    ...state,
    items: cursor ? state.items : [],
    loaded: cursor ? state.loaded : false,
    cursor: cursor ? state.cursor : null,
    criteria,
    error: undefined,
    failedCursor: undefined,
    loading: !cursor,
    loadingMore: Boolean(cursor),
  };
}
function mergePage(
  state: State,
  page: MessageSearchPage,
  cursor?: string,
): State {
  const items = new Map(
    (cursor ? state.items : []).map((item) => [item.id, item]),
  );
  page.items.forEach((item) => items.set(item.id, item));
  return {
    ...state,
    items: [...items.values()],
    cursor: page.nextCursor,
    loaded: true,
    loading: false,
    loadingMore: false,
  };
}

/** A failed continuation retains old pages only for transient failures. Denial
 * or session loss clears protected data; a rejected cursor restarts at page one.
 */
function failedPage(state: State, failure: unknown, cursor?: string): State {
  const error =
    failure instanceof MessageSearchError
      ? failure
      : new MessageSearchError('unavailable');
  const preserve = error.code === 'unavailable' && Boolean(cursor);
  return {
    ...state,
    items: preserve ? state.items : [],
    cursor: preserve ? state.cursor : null,
    loaded: preserve,
    loading: false,
    loadingMore: false,
    error,
    failedCursor: preserve ? cursor : undefined,
  };
}
