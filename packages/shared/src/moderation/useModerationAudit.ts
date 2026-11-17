import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ModerationError,
  moderationError,
  type ModerationAdapter,
} from './moderation';
import type {
  ModerationAuditEntry,
  ModerationAuditPage,
  NamedModerationAuditEntry,
} from './moderationAudit';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
  useModerationScope,
} from './moderationScope';

type AuditCatalog = {
  scope: ModerationScope;
  entries: readonly NamedModerationAuditEntry[];
  loaded: boolean;
  loading: boolean;
  stale: boolean;
  namesError: boolean;
  nextCursor: string | null;
  error?: ModerationError;
};

const empty = (scope: ModerationScope): AuditCatalog => ({
  scope,
  entries: [],
  loaded: false,
  loading: false,
  stale: false,
  namesError: false,
  nextCursor: null,
});

type Reader = {
  scope: ModerationScope;
  ref: ScopeRef;
  state: { current: AuditCatalog };
  pending: { current: AbortController | null };
  cursors: { current: Set<string> };
  update: (change: (value: AuditCatalog) => AuditCatalog) => void;
  accessLost: () => void;
};

/** Own the in-memory audit observation for one server and logical login.
 * Servers remains the ordering and authorization authority. Continuation errors
 * retain already-confirmed rows only as stale, while authorization loss, cursor
 * corruption, session replacement, or server replacement clears them immediately.
 */
export function useModerationAudit(
  serverId: string,
  adapter: ModerationAdapter,
  enabled: boolean,
  visible: boolean,
  refreshNavigation: () => void,
) {
  const scope = useModerationScope(serverId, adapter, enabled);
  const accessLost = useCallback(refreshNavigation, [refreshNavigation]);
  const { state, stateRef, update } = useAuditState(scope.scope, scope.ref);
  const pending = useRef<AbortController | null>(null);
  const cursors = useRef(new Set<string>());
  const reader = {
    ...scope,
    state: stateRef,
    pending,
    cursors,
    update,
    accessLost,
  };
  const refresh = useCallback(
    () => readAudit(reader, null),
    [scope.scope, scope.ref, update, accessLost],
  );
  useAuditLifetime(reader, visible, refresh);
  // Every moderation action appends an audit entry, so each of their events
  // is also the audit log's cue.
  useLiveRefresh(
    [
      'server.bans.changed',
      'server.member.mute_updated',
      'server.member.removed',
      'server.reports.changed',
    ],
    () => {
      if (visible) void refresh();
    },
    serverId,
  );
  return {
    ...state,
    refresh,
    loadMore: () =>
      state.nextCursor && !state.stale
        ? readAudit(reader, state.nextCursor)
        : Promise.resolve(),
    retryNames: () => retryNames(reader),
  };
}

function useAuditState(scope: ModerationScope, ref: ScopeRef) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const update = useCallback(
    (change: (value: AuditCatalog) => AuditCatalog) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : empty(scope)),
        );
    },
    [scope, ref],
  );
  return { state, stateRef, update };
}

/** Serialize refresh/load-more and publish raw identifiers before optional names. */
async function readAudit(reader: Reader, cursor: string | null): Promise<void> {
  if (
    !currentModerationScope(reader.scope, reader.ref) ||
    reader.pending.current
  )
    return;
  const controller = new AbortController();
  reader.pending.current = controller;
  const previous = reader.state.current;
  const current = () => currentRead(reader, controller);
  if (cursor === null) reader.cursors.current.clear();
  reader.update((value) => ({ ...value, loading: true, error: undefined }));
  try {
    const page = await reader.scope.adapter.listAudit(
      reader.scope.serverId,
      cursor,
      controller.signal,
    );
    if (!current()) return;
    const entries = mergePages(reader, previous, page, cursor);
    observePage(reader, entries, page);
    const names = await enrich(reader, page.entries, controller.signal);
    if (!current()) return;
    if (page.nextCursor) reader.cursors.current.add(page.nextCursor);
    reader.update((value) => applyNames(value, page.entries, names));
  } catch (failure) {
    if (current()) auditFailure(reader, failure);
  } finally {
    if (reader.pending.current === controller) reader.pending.current = null;
  }
}

function currentRead(reader: Reader, controller: AbortController): boolean {
  return (
    currentModerationScope(reader.scope, reader.ref) &&
    reader.pending.current === controller &&
    !controller.signal.aborted
  );
}

function mergePages(
  reader: Reader,
  previous: AuditCatalog,
  page: ModerationAuditPage,
  cursor: string | null,
): readonly NamedModerationAuditEntry[] {
  if (cursor === null) return page.entries;
  const ids = new Set(previous.entries.map((entry) => entry.id));
  const boundary = previous.entries.at(-1);
  const first = page.entries[0];
  if (
    page.entries.some((entry) => ids.has(entry.id)) ||
    (page.nextCursor !== null && reader.cursors.current.has(page.nextCursor)) ||
    (boundary && first && compareAuditEntries(boundary, first) <= 0)
  )
    throw new ModerationError('invalid_cursor');
  return [...previous.entries, ...page.entries];
}

function compareAuditEntries(
  left: ModerationAuditEntry,
  right: ModerationAuditEntry,
): number {
  return (
    Date.parse(left.occurredAt) - Date.parse(right.occurredAt) ||
    left.id.localeCompare(right.id)
  );
}

function observePage(
  reader: Reader,
  entries: readonly NamedModerationAuditEntry[],
  page: ModerationAuditPage,
) {
  reader.update((value) => ({
    ...value,
    entries,
    loaded: true,
    stale: false,
    namesError: false,
    nextCursor: page.nextCursor,
  }));
}

async function enrich(
  reader: Reader,
  entries: readonly ModerationAuditEntry[],
  signal: AbortSignal,
) {
  try {
    const ids = entries.flatMap((entry) => [
      entry.actorUserId,
      entry.targetUserId,
    ]);
    return {
      names: await reader.scope.adapter.names(ids, signal),
      failed: false,
    };
  } catch {
    return { names: new Map<string, string>(), failed: entries.length > 0 };
  }
}

function applyNames(
  state: AuditCatalog,
  pageEntries: readonly ModerationAuditEntry[],
  result: { names: ReadonlyMap<string, string>; failed: boolean },
): AuditCatalog {
  const pageIds = new Set(pageEntries.map((entry) => entry.id));
  return {
    ...state,
    loading: false,
    namesError: state.namesError || result.failed,
    entries: state.entries.map((entry) =>
      pageIds.has(entry.id)
        ? {
            ...entry,
            actorName: result.names.get(entry.actorUserId),
            targetName: result.names.get(entry.targetUserId),
          }
        : entry,
    ),
  };
}

function auditFailure(reader: Reader, failure: unknown) {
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

/** Name retry decorates the current IDs only; it never reauthorizes or rereads rows. */
async function retryNames(reader: Reader): Promise<void> {
  if (
    !currentModerationScope(reader.scope, reader.ref) ||
    reader.pending.current
  )
    return;
  const controller = new AbortController();
  reader.pending.current = controller;
  reader.update((value) => ({ ...value, loading: true }));
  try {
    const result = await enrich(
      reader,
      reader.state.current.entries,
      controller.signal,
    );
    if (currentRead(reader, controller))
      reader.update((value) => ({
        ...applyNames(value, value.entries, result),
        namesError: result.failed,
      }));
  } finally {
    if (reader.pending.current === controller) reader.pending.current = null;
  }
}

function useAuditLifetime(
  reader: Reader,
  visible: boolean,
  refresh: () => Promise<void>,
) {
  useEffect(() => {
    reader.cursors.current = new Set();
    return () => {
      reader.pending.current?.abort();
      reader.pending.current = null;
    };
  }, [reader.scope]);
  useEffect(() => {
    if (visible && reader.scope.enabled) void refresh();
  }, [visible, reader.scope, refresh]);
}
