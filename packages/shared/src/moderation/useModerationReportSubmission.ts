import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ModerationError,
  moderationError,
  type ModerationAdapter,
} from './moderation';
import {
  normalizeModerationReportReason,
  validateModerationReportReason,
  type CreateModerationReportCommand,
  type CreateModerationReportTarget,
} from './moderationReports';
import {
  currentModerationScope,
  type ModerationScope,
  type ScopeRef,
  useModerationScope,
} from './moderationScope';

export type ModerationReportSelection = Readonly<{
  target: CreateModerationReportTarget;
  label: string;
  requestId: string;
}>;

type Submission = Readonly<{
  scope: ModerationScope;
  selected: ModerationReportSelection | null;
  reason: string;
  busy: boolean;
  uncertain: boolean;
  duplicate: boolean;
  notice: string;
  error?: ModerationError;
}>;

const empty = (scope: ModerationScope): Submission => ({
  scope,
  selected: null,
  reason: '',
  busy: false,
  uncertain: false,
  duplicate: false,
  notice: '',
});

/** Own one memory-only report command. An uncertain response freezes the exact
 * request ID and normalized input for an explicit retry; it is never replayed
 * automatically and a scope change retires every late result.
 */
export function useModerationReportSubmission(
  serverId: string,
  adapter: ModerationAdapter | undefined,
  requestId: () => string,
  refreshNavigation?: () => void,
) {
  const enabled = Boolean(adapter?.createReport);
  const fallback = adapter ?? unavailableAdapter;
  const { scope, ref } = useModerationScope(serverId, fallback, enabled);
  const { state, stateRef, update } = useSubmissionState(scope, ref);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [scope],
  );
  const select = useCallback(
    (target: CreateModerationReportTarget, label: string) => {
      if (!enabled || pending.current || stateRef.current.selected)
        return false;
      update(() => ({
        ...empty(scope),
        selected: { target, label, requestId: requestId() },
      }));
      return true;
    },
    [enabled, requestId, scope, stateRef, update],
  );
  const setReason = useCallback(
    (reason: string) => {
      if (pending.current || stateRef.current.uncertain) return;
      update((value) => ({
        ...value,
        reason,
        duplicate: false,
        error: undefined,
      }));
    },
    [stateRef, update],
  );
  const cancel = useCallback(() => {
    if (!pending.current)
      update((value) => ({ ...empty(scope), notice: value.notice }));
  }, [scope, update]);
  const execute = useCallback(
    () =>
      submitReport(scope, ref, stateRef, pending, update, refreshNavigation),
    [scope, ref, stateRef, update, refreshNavigation],
  );
  const validationError = state.selected
    ? validateModerationReportReason(state.reason)
    : undefined;
  return {
    ...state,
    available: enabled,
    validationError,
    select,
    setReason,
    cancel,
    submit: execute,
    retry: execute,
    clearNotice: () => update((value) => ({ ...value, notice: '' })),
  };
}

function useSubmissionState(scope: ModerationScope, ref: ScopeRef) {
  const [stored, setStored] = useState(() => empty(scope));
  const state = stored.scope === scope ? stored : empty(scope);
  const stateRef = useRef(state);
  stateRef.current = state;
  const update = useCallback(
    (change: (value: Submission) => Submission) => {
      if (currentModerationScope(scope, ref))
        setStored((value) =>
          change(value.scope === scope ? value : empty(scope)),
        );
    },
    [scope, ref],
  );
  return { state, stateRef, update };
}

async function submitReport(
  scope: ModerationScope,
  ref: ScopeRef,
  state: { current: Submission },
  pending: { current: AbortController | null },
  update: (change: (value: Submission) => Submission) => void,
  refreshNavigation?: () => void,
): Promise<boolean> {
  const currentState = state.current;
  const selected = currentState.selected;
  const create = scope.adapter.createReport;
  if (
    !selected ||
    !create ||
    pending.current ||
    !currentModerationScope(scope, ref)
  )
    return false;
  const validation = validateModerationReportReason(currentState.reason);
  if (validation) {
    update((value) => ({
      ...value,
      error: new ModerationError('invalid_input'),
    }));
    return false;
  }
  const command: CreateModerationReportCommand = {
    requestId: selected.requestId,
    target: selected.target,
    reason: normalizeModerationReportReason(currentState.reason),
  };
  const controller = new AbortController();
  pending.current = controller;
  const current = () =>
    currentModerationScope(scope, ref) &&
    pending.current === controller &&
    !controller.signal.aborted;
  update((value) => ({
    ...value,
    busy: true,
    duplicate: false,
    error: undefined,
  }));
  try {
    await create(scope.serverId, command, controller.signal);
    if (!current()) return false;
    update(() => ({
      ...empty(scope),
      notice: 'Reporte enviado. Los moderadores ya pueden revisarlo.',
    }));
    return true;
  } catch (failure) {
    if (!current()) return false;
    const error = moderationError(failure);
    const denied = ['session_expired', 'forbidden', 'unavailable'].includes(
      error.code,
    );
    update((value) => ({
      ...value,
      busy: false,
      uncertain: value.uncertain || error.code === 'uncertain',
      duplicate: error.code === 'report_already_pending',
      error,
    }));
    if (denied) refreshNavigation?.();
    return false;
  } finally {
    if (pending.current === controller) pending.current = null;
  }
}

const unavailableAdapter = {
  list: async () => {
    throw new ModerationError('service_unavailable');
  },
  listAudit: async () => {
    throw new ModerationError('service_unavailable');
  },
  listBans: async () => {
    throw new ModerationError('service_unavailable');
  },
  revokeBan: async () => {
    throw new ModerationError('service_unavailable');
  },
  ban: async () => {
    throw new ModerationError('service_unavailable');
  },
  current: async () => {
    throw new ModerationError('service_unavailable');
  },
  applyMute: async () => {
    throw new ModerationError('service_unavailable');
  },
  currentMute: async () => {
    throw new ModerationError('service_unavailable');
  },
  revokeMute: async () => {
    throw new ModerationError('service_unavailable');
  },
  names: async () => new Map<string, string>(),
} satisfies ModerationAdapter;
