import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ModerationError,
  moderationError,
  type ModerationAdapter,
} from './moderation';
import {
  moderationReportTargetUserId,
  type ModerationReport,
  type ModerationReportPage,
  type ModerationReportStatus,
  type NamedModerationReport,
} from './moderationReports';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
  useModerationScope,
} from './moderationScope';

type Catalog = Readonly<{
  scope: ModerationScope;
  reports: readonly NamedModerationReport[];
  loaded: boolean;
  loading: boolean;
  stale: boolean;
  namesError: boolean;
  nextCursor: string | null;
  error?: ModerationError;
}>;

type Resolution = Readonly<{
  scope: ModerationScope;
  selected: NamedModerationReport | null;
  status: Exclude<ModerationReportStatus, 'pending'> | null;
  busy: boolean;
  uncertain: boolean;
  notice: string;
  error?: ModerationError;
}>;

const emptyCatalog = (scope: ModerationScope): Catalog => ({
  scope,
  reports: [],
  loaded: false,
  loading: false,
  stale: false,
  namesError: false,
  nextCursor: null,
});

const emptyResolution = (scope: ModerationScope): Resolution => ({
  scope,
  selected: null,
  status: null,
  busy: false,
  uncertain: false,
  notice: '',
});

type Reader = Readonly<{
  scope: ModerationScope;
  ref: ScopeRef;
  state: { current: Catalog };
  pending: { current: AbortController | null };
  cursors: { current: Set<string> };
  resolved: { current: Set<string> };
  update: (change: (value: Catalog) => Catalog) => void;
  accessLost: () => void;
}>;

/** Own the protected pending-report inbox and one resolution mutation for the
 * current server/login. Rows are memory-only and remain stale only after a
 * transient continuation failure; denial and scope retirement clear them.
 */
export function useModerationReports(
  serverId: string,
  adapter: ModerationAdapter,
  enabled: boolean,
  visible: boolean,
  refreshNavigation: () => void,
) {
  const available = Boolean(adapter.listReports && adapter.resolveReport);
  const scope = useModerationScope(serverId, adapter, enabled && available);
  const refreshNavigationRef = useRef(refreshNavigation);
  refreshNavigationRef.current = refreshNavigation;
  const accessLost = useCallback(() => refreshNavigationRef.current(), []);
  const catalog = useCatalogState(scope.scope, scope.ref);
  const pending = useRef<AbortController | null>(null);
  const cursors = useRef(new Set<string>());
  const resolved = useRef(new Set<string>());
  const reader: Reader = {
    ...scope,
    state: catalog.stateRef,
    pending,
    cursors,
    resolved,
    update: catalog.update,
    accessLost,
  };
  const refresh = useCallback(
    () => readReports(reader, null),
    [scope.scope, scope.ref, catalog.update, accessLost],
  );
  useReportCatalogLifetime(reader, visible, refresh);
  useLiveRefresh(
    ['server.reports.changed'],
    () => {
      if (visible) void refresh();
    },
    serverId,
  );
  const remove = useCallback(
    (id: string) => {
      resolved.current.add(id);
      catalog.update((value) => ({
        ...value,
        reports: value.reports.filter((report) => report.id !== id),
      }));
    },
    [catalog.update],
  );
  const resolution = useReportResolution(
    scope.scope,
    scope.ref,
    remove,
    refresh,
    accessLost,
  );
  return {
    ...catalog.state,
    available,
    refresh,
    loadMore: () =>
      catalog.state.nextCursor && !catalog.state.stale
        ? readReports(reader, catalog.state.nextCursor)
        : Promise.resolve(),
    retryNames: () => retryReportNames(reader),
    resolution,
  };
}

function useCatalogState(scope: ModerationScope, ref: ScopeRef) {
  const [stored, setStored] = useState(() => emptyCatalog(scope));
  const state = stored.scope === scope ? stored : emptyCatalog(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const update = useCallback(
    (change: (value: Catalog) => Catalog) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : emptyCatalog(scope)),
        );
    },
    [scope, ref],
  );
  return { state, stateRef, update };
}

async function readReports(reader: Reader, cursor: string | null) {
  const list = reader.scope.adapter.listReports;
  if (
    !list ||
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
    const page = await list(reader.scope.serverId, cursor, controller.signal);
    if (!current()) return;
    const reports = mergePages(reader, previous, page, cursor).filter(
      (report) => !reader.resolved.current.has(report.id),
    );
    reader.update((value) => ({
      ...value,
      reports,
      loaded: true,
      stale: false,
      namesError: false,
      nextCursor: page.nextCursor,
    }));
    const enriched = await enrichReports(
      reader.scope,
      page.reports,
      controller.signal,
    );
    if (!current()) return;
    if (page.nextCursor) reader.cursors.current.add(page.nextCursor);
    const byId = new Map(enriched.reports.map((report) => [report.id, report]));
    reader.update((value) => ({
      ...value,
      loading: false,
      namesError: value.namesError || enriched.failed,
      reports: value.reports
        .filter((report) => !reader.resolved.current.has(report.id))
        .map((report) => byId.get(report.id) ?? report),
    }));
  } catch (failure) {
    if (current()) reportReadFailure(reader, failure);
  } finally {
    if (reader.pending.current === controller) reader.pending.current = null;
  }
}

function mergePages(
  reader: Reader,
  previous: Catalog,
  page: ModerationReportPage,
  cursor: string | null,
): readonly NamedModerationReport[] {
  if (cursor === null) return page.reports;
  const ids = new Set(previous.reports.map((report) => report.id));
  const boundary = previous.reports.at(-1);
  const first = page.reports[0];
  if (
    page.reports.some((report) => ids.has(report.id)) ||
    (page.nextCursor && reader.cursors.current.has(page.nextCursor)) ||
    (boundary && first && compareReports(boundary, first) <= 0)
  )
    throw new ModerationError('invalid_cursor');
  return [...previous.reports, ...page.reports];
}

function compareReports(left: ModerationReport, right: ModerationReport) {
  return (
    Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

async function enrichReports(
  scope: ModerationScope,
  reports: readonly ModerationReport[],
  signal: AbortSignal,
) {
  const ids = [
    ...new Set(
      reports.flatMap((report) => [
        report.reporterUserId,
        moderationReportTargetUserId(report.target),
        ...(report.resolvedByUserId ? [report.resolvedByUserId] : []),
      ]),
    ),
  ];
  try {
    const names = await scope.adapter.names(ids, signal);
    return {
      reports: reports.map((report) => ({
        ...report,
        reporterName: names.get(report.reporterUserId),
        targetName: names.get(moderationReportTargetUserId(report.target)),
        resolverName: report.resolvedByUserId
          ? names.get(report.resolvedByUserId)
          : undefined,
      })),
      failed: ids.some((id) => !names.has(id)),
    };
  } catch {
    return { reports, failed: reports.length > 0 };
  }
}

function currentRead(reader: Reader, controller: AbortController) {
  return (
    currentModerationScope(reader.scope, reader.ref) &&
    reader.pending.current === controller &&
    !controller.signal.aborted
  );
}

function reportReadFailure(reader: Reader, failure: unknown) {
  const error = moderationError(failure);
  const denied = ['forbidden', 'unavailable', 'session_expired'].includes(
    error.code,
  );
  const invalid = denied || error.code === 'invalid_cursor';
  reader.update((value) => ({
    ...(invalid ? emptyCatalog(reader.scope) : value),
    loading: false,
    stale: !invalid && value.loaded,
    error,
  }));
  if (denied) reader.accessLost();
}

async function retryReportNames(reader: Reader) {
  if (
    !currentModerationScope(reader.scope, reader.ref) ||
    reader.pending.current
  )
    return;
  const controller = new AbortController();
  reader.pending.current = controller;
  reader.update((value) => ({ ...value, loading: true }));
  try {
    const result = await enrichReports(
      reader.scope,
      reader.state.current.reports,
      controller.signal,
    );
    if (currentRead(reader, controller))
      reader.update((value) => ({
        ...value,
        reports: result.reports.filter(
          (report) => !reader.resolved.current.has(report.id),
        ),
        loading: false,
        namesError: result.failed,
      }));
  } finally {
    if (reader.pending.current === controller) reader.pending.current = null;
  }
}

function useReportCatalogLifetime(
  reader: Reader,
  visible: boolean,
  refresh: () => Promise<void>,
) {
  useEffect(() => {
    reader.cursors.current = new Set();
    reader.resolved.current = new Set();
    return () => {
      reader.pending.current?.abort();
      reader.pending.current = null;
    };
  }, [reader.scope]);
  useEffect(() => {
    if (visible && reader.scope.enabled) void refresh();
  }, [visible, reader.scope, refresh]);
}

function useReportResolution(
  scope: ModerationScope,
  ref: ScopeRef,
  remove: (id: string) => void,
  refresh: () => Promise<void>,
  accessLost: () => void,
) {
  const [stored, setStored] = useState(() => emptyResolution(scope));
  const state = stored.scope === scope ? stored : emptyResolution(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const pending = useRef<AbortController | null>(null);
  const update = useCallback(
    (change: (value: Resolution) => Resolution) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : emptyResolution(scope)),
        );
    },
    [scope, ref],
  );
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [scope],
  );
  const select = (
    report: NamedModerationReport,
    status: Exclude<ModerationReportStatus, 'pending'>,
  ) => {
    if (!pending.current && !stateRef.current.selected) {
      update(() => ({ ...emptyResolution(scope), selected: report, status }));
      return true;
    }
    return false;
  };
  const cancel = () => {
    if (!pending.current)
      update((value) => ({ ...emptyResolution(scope), notice: value.notice }));
  };
  const execute = () =>
    resolveReport(
      scope,
      ref,
      stateRef,
      pending,
      update,
      remove,
      refresh,
      accessLost,
    );
  return {
    ...state,
    select,
    cancel,
    submit: execute,
    retry: execute,
  };
}

async function resolveReport(
  scope: ModerationScope,
  ref: ScopeRef,
  state: { current: Resolution },
  pending: { current: AbortController | null },
  update: (change: (value: Resolution) => Resolution) => void,
  remove: (id: string) => void,
  refresh: () => Promise<void>,
  accessLost: () => void,
) {
  const selected = state.current.selected;
  const status = state.current.status;
  const resolve = scope.adapter.resolveReport;
  if (
    !selected ||
    !status ||
    !resolve ||
    pending.current ||
    !currentModerationScope(scope, ref)
  )
    return false;
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) &&
    pending.current === controller &&
    !controller.signal.aborted;
  update((value) => ({ ...value, busy: true, error: undefined }));
  try {
    const result = await resolve(
      scope.serverId,
      selected.id,
      status,
      controller.signal,
    );
    if (!current()) return false;
    assertResolution(selected, result, status);
    remove(selected.id);
    update(() => ({
      ...emptyResolution(scope),
      notice:
        status === 'reviewed'
          ? 'Reporte marcado como revisado.'
          : 'Reporte descartado.',
    }));
    void refresh();
    return true;
  } catch (failure) {
    if (!current()) return false;
    const error = moderationError(failure);
    const denied = ['forbidden', 'unavailable', 'session_expired'].includes(
      error.code,
    );
    const already = error.code === 'report_already_resolved';
    update((value) => ({
      ...value,
      busy: false,
      uncertain: value.uncertain || error.code === 'uncertain',
      error,
    }));
    if (already) {
      remove(selected.id);
      void refresh();
    }
    if (denied) accessLost();
    return false;
  } finally {
    if (pending.current === controller) pending.current = null;
  }
}

function assertResolution(
  selected: NamedModerationReport,
  result: ModerationReport,
  status: Exclude<ModerationReportStatus, 'pending'>,
) {
  if (
    result.id !== selected.id ||
    result.serverId !== selected.serverId ||
    result.reporterUserId !== selected.reporterUserId ||
    result.requestId !== selected.requestId ||
    result.reason !== selected.reason ||
    result.createdAt !== selected.createdAt ||
    JSON.stringify(result.target) !== JSON.stringify(selected.target) ||
    result.status !== status ||
    !result.resolvedAt ||
    !result.resolvedByUserId
  )
    throw new ModerationError('uncertain');
}
