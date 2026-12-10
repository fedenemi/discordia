import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ModerationError,
  moderationError,
  type NamedServerBan,
  type ServerBanPage,
} from './moderation';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
} from './moderationScope';

type Catalog = {
  scope: ModerationScope;
  bans: readonly NamedServerBan[];
  loaded: boolean;
  loading: boolean;
  stale: boolean;
  namesError: boolean;
  nextCursor: string | null;
  error?: ModerationError;
};
const empty = (scope: ModerationScope): Catalog => ({
  scope,
  bans: [],
  loaded: false,
  loading: false,
  stale: false,
  namesError: false,
  nextCursor: null,
});
type Reader = {
  scope: ModerationScope;
  ref: ScopeRef;
  state: { current: Catalog };
  pending: { current: AbortController | null };
  revoked: { current: Set<string> };
  cursors: { current: Set<string> };
  update: (change: (value: Catalog) => Catalog) => void;
  accessLost: () => void;
};

/** Read active bans independently of the membership roster and its access_version.
 * Each page is a fresh observation. Acknowledged revocations are filtered from
 * late reads for this scope; names decorate UUID identity and may be absent.
 * Visibility starts reads, while closing the panel preserves command ownership.
 */
export function useActiveBans(
  scope: ModerationScope,
  ref: ScopeRef,
  visible: boolean,
  accessLost: () => void,
) {
  const { state, stateRef, update } = useCatalogState(scope, ref);
  const pending = useRef<AbortController | null>(null);
  const revoked = useRef(new Set<string>());
  const cursors = useRef(new Set<string>());
  const reader = {
    scope,
    ref,
    state: stateRef,
    pending,
    revoked,
    cursors,
    update,
    accessLost,
  };
  const refresh = useCallback(
    () => readCatalog(reader, null),
    [scope, ref, update, accessLost],
  );
  useCatalogLifetime(reader, visible, refresh);
  useLiveRefresh(
    ['server.bans.changed'],
    () => {
      if (visible) void refresh();
    },
    scope.serverId,
  );
  const loadMore = () => {
    if (state.nextCursor && !pending.current)
      void readCatalog(reader, state.nextCursor);
  };
  const remove = useCallback(
    (id: string) => {
      revoked.current.add(id);
      update((value) => ({
        ...value,
        bans: value.bans.filter((ban) => ban.id !== id),
      }));
    },
    [update],
  );
  return {
    ...state,
    refresh,
    loadMore,
    remove,
    retryNames: () => retryCatalogNames(reader),
  };
}

function useCatalogState(scope: ModerationScope, ref: ScopeRef) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const update = useCallback(
    (change: (value: Catalog) => Catalog) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : empty(scope)),
        );
    },
    [scope, ref],
  );
  return { state, stateRef, update };
}

/** Cancel replaced observations, including name enrichment. Cursor cycles or
 * duplicate continuation rows invalidate the accumulated list; temporary read
 * errors preserve it as stale, while authorization loss clears protected rows.
 */
async function readCatalog(reader: Reader, cursor: string | null) {
  const { scope, ref, pending, update } = reader;
  if (
    !currentModerationScope(scope, ref) ||
    (cursor !== null && pending.current)
  )
    return;
  pending.current?.abort();
  const controller = new AbortController();
  pending.current = controller;
  const previous = reader.state.current;
  const current = () =>
    currentModerationScope(scope, ref) &&
    pending.current === controller &&
    !controller.signal.aborted;
  if (cursor === null) reader.cursors.current.clear();
  update((value) => ({ ...value, loading: true, error: undefined }));
  try {
    const page = await scope.adapter.listBans(
      scope.serverId,
      cursor,
      controller.signal,
    );
    if (!current()) return;
    const rows = mergeCatalog(reader, previous, page, cursor);
    observeCatalogPage(reader, rows, page);
    const enriched = await enrichBans(scope, page.bans, controller.signal);
    if (!current()) return;
    if (page.nextCursor) reader.cursors.current.add(page.nextCursor);
    const names = new Map(enriched.bans.map((ban) => [ban.id, ban]));
    update((value) => ({
      ...value,
      loading: false,
      bans: value.bans
        .filter((ban) => !reader.revoked.current.has(ban.id))
        .map((ban) => names.get(ban.id) ?? ban),
      namesError: enriched.failed || (cursor !== null && previous.namesError),
    }));
  } catch (failure) {
    if (current()) catalogFailure(reader, failure);
  } finally {
    if (pending.current === controller) pending.current = null;
  }
}

function mergeCatalog(
  reader: Reader,
  previous: Catalog,
  page: ServerBanPage,
  cursor: string | null,
) {
  const ids = new Set(previous.bans.map((ban) => ban.id));
  const users = new Set(previous.bans.map((ban) => ban.userId));
  if (
    cursor !== null &&
    (page.bans.some((ban) => ids.has(ban.id) || users.has(ban.userId)) ||
      (page.nextCursor !== null && reader.cursors.current.has(page.nextCursor)))
  )
    throw new ModerationError('invalid_cursor');
  return [...(cursor === null ? [] : previous.bans), ...page.bans].filter(
    (ban) => !reader.revoked.current.has(ban.id),
  );
}

function catalogFailure(reader: Reader, failure: unknown) {
  const error = moderationError(failure);
  const denied = ['forbidden', 'unavailable', 'session_expired'].includes(
    error.code,
  );
  const invalid = denied || error.code === 'invalid_cursor';
  reader.update((value) => ({
    ...(invalid ? empty(reader.scope) : value),
    loading: false,
    stale: !invalid && value.loaded,
    error,
  }));
  if (denied) reader.accessLost();
}

async function enrichBans(
  scope: ModerationScope,
  bans: readonly NamedServerBan[],
  signal: AbortSignal,
) {
  try {
    const names = await scope.adapter.names(
      bans.map((ban) => ban.userId),
      signal,
    );
    return {
      bans: bans.map((ban) => ({ ...ban, displayName: names.get(ban.userId) })),
      failed: bans.some((ban) => !names.has(ban.userId)),
    };
  } catch {
    return { bans, failed: bans.length > 0 };
  }
}

/** A name retry does not reread or authorize bans and cannot revive a row removed
 * by a concurrent revocation. It shares the catalog's cancellation and scope.
 */
async function retryCatalogNames(reader: Reader) {
  const { scope, ref, pending, update } = reader;
  if (!currentModerationScope(scope, ref) || pending.current) return;
  const controller = new AbortController();
  pending.current = controller;
  update((value) => ({ ...value, loading: true }));
  try {
    const result = await enrichBans(
      scope,
      reader.state.current.bans,
      controller.signal,
    );
    if (
      currentModerationScope(scope, ref) &&
      pending.current === controller &&
      !controller.signal.aborted
    )
      update((value) => ({
        ...value,
        loading: false,
        namesError: result.failed,
        bans: result.bans.filter((ban) => !reader.revoked.current.has(ban.id)),
      }));
  } finally {
    if (pending.current === controller) pending.current = null;
  }
}

function observeCatalogPage(
  reader: Reader,
  rows: readonly NamedServerBan[],
  page: ServerBanPage,
) {
  reader.update((value) => ({
    ...value,
    bans: rows,
    loaded: true,
    namesError: false,
    stale: false,
    nextCursor: page.nextCursor,
  }));
}

/** Scope retirement aborts observations and drops local cursor/revocation filters. */
function useCatalogLifetime(
  reader: Reader,
  visible: boolean,
  refresh: () => Promise<void>,
) {
  const { scope, pending, revoked, cursors } = reader;
  useEffect(() => {
    revoked.current = new Set();
    cursors.current = new Set();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [scope]);
  useEffect(() => {
    if (visible && scope.enabled) void refresh();
  }, [visible, scope, refresh]);
}
