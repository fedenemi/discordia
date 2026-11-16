import { useLiveRefresh } from '../live/LiveGatewayProvider';
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { mockServersAdapter } from './mockServersAdapter';
import {
  serverSessionKey,
  subscribeToServerRetirement,
  terminalServerIds,
} from './serverRetirement';
import {
  mergeServerMetadata,
  useServerMetadataSession,
} from './serverMetadataSession';
import {
  useServerNavigation,
  type NavigationLiveOptions,
} from './useServerNavigation';
import {
  createServerRequestId,
  isNavigationOrderVersion,
  ServerError,
  serverErrorMessage,
  validateCategoryName,
  validateChannelName,
  validateChannelTopic,
  validateServerIcon,
  validateServerName,
  type ChannelKind,
  type ServerCategory,
  type ServerChannel,
  type ServerIconUpload,
  type ServerDetail,
  type NavigationOrderMove,
  type ReorderNavigationResult,
  type ServerPage,
  type ServerSummary,
  type ServersAdapter,
  type CreateServerInput,
  type UpdateChannelInput,
} from './servers';

type ServerListState = Readonly<{
  data: readonly ServerSummary[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
}>;
type ServerListAction =
  | { type: 'reset' }
  | { type: 'remove'; id: string }
  | { type: 'begin' | 'moreBegin' }
  | { type: 'replace' | 'append'; page: ServerPage }
  | { type: 'failed' | 'moreFailed'; error: string };

const initialServerList: ServerListState = {
  data: [],
  nextCursor: null,
  loading: true,
  loadingMore: false,
  error: '',
};

type SessionIdentityKey = Readonly<{ userId: string; sessionId: string }>;

function currentSessionIdentity(): SessionIdentityKey | undefined {
  const session = getActiveSession();
  return session
    ? {
        userId: session.identity.userId,
        sessionId: session.identity.sessionId,
      }
    : undefined;
}

function sameSessionIdentity(
  previous: SessionIdentityKey | undefined,
  current: SessionIdentityKey | undefined,
): boolean {
  // Token/presentation updates keep these IDs; only account/session changes retire
  // a pending request snapshot and release its idempotency key.
  return (
    previous?.userId === current?.userId &&
    previous?.sessionId === current?.sessionId
  );
}

function reduceServerList(
  state: ServerListState,
  action: ServerListAction,
): ServerListState {
  switch (action.type) {
    case 'reset':
      return initialServerList;
    case 'remove':
      return {
        ...state,
        data: state.data.filter((item) => item.id !== action.id),
        nextCursor: null,
        loading: false,
        loadingMore: false,
      };
    case 'begin':
      return { ...state, loading: true, loadingMore: false, error: '' };
    case 'moreBegin':
      return { ...state, loadingMore: true, error: '' };
    case 'replace':
      return {
        ...state,
        data: action.page.servers,
        nextCursor: action.page.nextCursor,
        loading: false,
      };
    case 'append':
      return {
        ...state,
        data: [...state.data, ...action.page.servers],
        nextCursor: action.page.nextCursor,
        loadingMore: false,
      };
    case 'failed':
      return { ...state, loading: false, error: action.error };
    case 'moreFailed':
      return { ...state, loadingMore: false, error: action.error };
  }
}

type ServerListReads = {
  generation: number;
  morePending: boolean;
  moreRequest: number;
  key: string | null;
};

/** Invalidate both page owners before cursor repair or terminal withdrawal. */
function retireListReads(reads: ServerListReads) {
  reads.generation++;
  reads.moreRequest++;
  reads.morePending = false;
  return reads.generation;
}

/** The login-wide terminal subscription also observes logical session changes.
 * Token renewal does not replace pages; another login starts empty discovery.
 */
function useServerListReads(
  adapter: ServersAdapter,
  attempt: number,
  dispatch: Dispatch<ServerListAction>,
) {
  const terminal = useSyncExternalStore(
    subscribeToServerRetirement,
    terminalServerIds,
    terminalServerIds,
  );
  const key = serverSessionKey();
  const reads = useRef<ServerListReads>({
    generation: 0,
    morePending: false,
    moreRequest: 0,
    key,
  }).current;
  useEffect(() => {
    const current = retireListReads(reads);
    if (reads.key !== key) {
      reads.key = key;
      dispatch({ type: 'reset' });
    }
    dispatch({ type: 'begin' });
    void adapter.list().then(
      (page) => {
        if (reads.generation === current && key === serverSessionKey())
          dispatch({ type: 'replace', page });
      },
      (failure: unknown) => {
        if (reads.generation === current && key === serverSessionKey())
          dispatch({ type: 'failed', error: serverErrorMessage(failure) });
      },
    );
    return () => {
      reads.generation++;
    };
  }, [adapter, attempt, key, terminal, dispatch, reads]);
  return { key, reads, terminal };
}

/** Both subscribed snapshots are explicit inputs so Android's compiler cannot
 * cache a visible entry after deletion or retain its previous settings revision.
 */
function visibleServers(
  data: readonly ServerSummary[],
  observations: ReturnType<typeof useServerMetadataSession>['observations'],
  terminal: ReadonlySet<string>,
) {
  return data
    .filter(
      (item) => !terminal.has(item.id) && !observations[item.id]?.unavailable,
    )
    .map((item) => mergeServerMetadata(item, observations[item.id]));
}

export function useServerList(adapter: ServersAdapter = mockServersAdapter) {
  const { coordinator, observations } = useServerMetadataSession();
  const [state, dispatch] = useReducer(reduceServerList, initialServerList);
  const [attempt, setAttempt] = useState(0);
  const { key, reads, terminal } = useServerListReads(
    adapter,
    attempt,
    dispatch,
  );
  const loadMore = useServerListPaging(
    adapter,
    state.nextCursor,
    key,
    reads,
    dispatch,
  );
  // Capture page ownership during render: the read effect updates its ref before
  // the reset dispatch renders, so consulting that ref later could expose old pages.
  const current = reads.key === key;
  useEffect(() => {
    if (current) state.data.forEach((value) => coordinator?.observe(value));
  }, [coordinator, state.data, current]);
  useLiveRefresh(['server.joined', 'server.left'], () => {
    if (key === serverSessionKey()) setAttempt((value) => value + 1);
  });
  return {
    ...(current ? state : initialServerList),
    data: current ? visibleServers(state.data, observations, terminal) : [],
    /** Departure repairs the cursor but permits rejoin; terminal filtering lives
     * separately in the logical login and applies to every later page. */
    remove: useCallback(
      (id: string) => {
        if (key !== serverSessionKey()) return;
        retireListReads(reads);
        dispatch({ type: 'remove', id });
        setAttempt((value) => value + 1);
      },
      [key, reads],
    ),
    retry: useCallback(() => {
      if (key === serverSessionKey()) setAttempt((value) => value + 1);
    }, [key]),
    loadMore,
  };
}

/** A page belongs to its captured login/generation, including after ignored
 * cancellation. A terminal exclusion also repairs cursor state through page one.
 */
function useServerListPaging(
  adapter: ServersAdapter,
  nextCursor: string | null,
  key: string | null,
  reads: ServerListReads,
  dispatch: Dispatch<ServerListAction>,
) {
  return useCallback(async () => {
    if (!nextCursor || reads.morePending || key !== serverSessionKey()) return;
    reads.morePending = true;
    const current = reads.generation;
    const request = ++reads.moreRequest;
    dispatch({ type: 'moreBegin' });
    try {
      const page = await adapter.list(nextCursor);
      if (reads.generation === current && key === serverSessionKey())
        dispatch({ type: 'append', page });
    } catch (failure) {
      if (reads.generation === current && key === serverSessionKey())
        dispatch({ type: 'moreFailed', error: serverErrorMessage(failure) });
    } finally {
      if (reads.moreRequest === request) reads.morePending = false;
    }
  }, [adapter, nextCursor, key, reads, dispatch]);
}

export function useServerDetail(
  id: string,
  adapter: ServersAdapter = mockServersAdapter,
  options?: NavigationLiveOptions,
) {
  return useServerNavigation(id, adapter, options);
}

type StateSetter<T> = Dispatch<SetStateAction<T>>;
type RefCell<T> = { current: T };

type CreateServerAttemptForm = Readonly<{
  name: string;
  icon: ServerIconUpload | undefined;
  iconError: string | undefined;
}>;

type CreateServerAttemptOptions = Readonly<{
  form: CreateServerAttemptForm;
  adapter: ServersAdapter;
  createRequestId: () => string;
  onCreated: (server: ServerSummary) => void;
  setNameError: StateSetter<string | undefined>;
  setIconError: StateSetter<string | undefined>;
}>;

type CreateServerAttemptState = Readonly<{
  submitting: RefCell<boolean>;
  mounted: RefCell<boolean>;
  sessionGeneration: RefCell<number>;
  sessionIdentity: RefCell<SessionIdentityKey | undefined>;
  snapshot: RefCell<CreateServerInput | undefined>;
  uncertainOutcome: RefCell<boolean>;
  setError: StateSetter<string>;
  setBusy: StateSetter<boolean>;
  setUncertain: StateSetter<boolean>;
}>;

type CreateServerEditGuard = Readonly<{
  canEdit: () => boolean;
  clearError: () => void;
}>;

function useCreateServerSessionLifecycle(state: CreateServerAttemptState) {
  const {
    mounted,
    sessionGeneration,
    sessionIdentity,
    snapshot,
    submitting,
    uncertainOutcome,
    setBusy,
    setUncertain,
    setError,
  } = state;

  useEffect(() => {
    mounted.current = true;
    sessionIdentity.current = currentSessionIdentity();
    const unsubscribe = subscribeToSession(() => {
      const nextIdentity = currentSessionIdentity();
      if (sameSessionIdentity(sessionIdentity.current, nextIdentity)) return;
      sessionIdentity.current = nextIdentity;
      sessionGeneration.current += 1;
      snapshot.current = undefined;
      submitting.current = false;
      uncertainOutcome.current = false;
      if (mounted.current) {
        setBusy(false);
        setUncertain(false);
        setError('');
      }
    });
    return () => {
      mounted.current = false;
      sessionGeneration.current += 1;
      unsubscribe();
    };
  }, [
    mounted,
    sessionGeneration,
    sessionIdentity,
    snapshot,
    submitting,
    uncertainOutcome,
    setBusy,
    setUncertain,
    setError,
  ]);
}

function prepareServerCreateRequest(
  options: CreateServerAttemptOptions,
  state: CreateServerAttemptState,
): CreateServerInput | undefined {
  const { form, createRequestId, setNameError, setIconError } = options;
  const existing = state.snapshot.current;
  if (existing) {
    state.setError('');
    return existing;
  }

  const invalidName = validateServerName(form.name);
  const invalidIcon = form.icon ? validateServerIcon(form.icon) : undefined;
  setNameError(invalidName);
  if (invalidIcon) setIconError(invalidIcon);
  state.setError('');
  if (invalidName || invalidIcon || form.iconError) return undefined;

  const request = {
    name: form.name,
    requestId: createRequestId(),
    ...(form.icon ? { icon: form.icon } : {}),
  };
  state.snapshot.current = request;
  return request;
}

function isCurrentCreateSession(
  state: CreateServerAttemptState,
  generation: number,
): boolean {
  return (
    state.mounted.current && state.sessionGeneration.current === generation
  );
}

function recordServerCreateSuccess(
  options: CreateServerAttemptOptions,
  state: CreateServerAttemptState,
  server: ServerSummary,
  generation: number,
): void {
  if (!isCurrentCreateSession(state, generation)) return;
  state.snapshot.current = undefined;
  state.uncertainOutcome.current = false;
  state.setUncertain(false);
  options.onCreated(server);
}

function recordServerCreateFailure(
  state: CreateServerAttemptState,
  failure: unknown,
  request: CreateServerInput,
  generation: number,
): void {
  if (!isCurrentCreateSession(state, generation)) return;
  const thisOutcomeUncertain =
    !(failure instanceof ServerError) || failure.outcomeUncertain;
  // A later retry rejection cannot resolve an earlier request still in flight.
  if (thisOutcomeUncertain) state.uncertainOutcome.current = true;
  const outcomeUncertain = state.uncertainOutcome.current;
  state.snapshot.current = outcomeUncertain ? request : undefined;
  state.setUncertain(outcomeUncertain);
  const message = serverErrorMessage(failure);
  const hint =
    ' Podés reintentar la misma creación o volver a la lista para comprobar el resultado.';
  state.setError(outcomeUncertain ? `${message}${hint}` : message);
}

function finishServerCreate(
  state: CreateServerAttemptState,
  generation: number,
): void {
  if (state.sessionGeneration.current !== generation) return;
  state.submitting.current = false;
  if (state.mounted.current) state.setBusy(false);
}

async function submitServerCreate(
  options: CreateServerAttemptOptions,
  state: CreateServerAttemptState,
): Promise<void> {
  if (state.submitting.current) return;
  const request = prepareServerCreateRequest(options, state);
  if (!request) return;

  const generation = state.sessionGeneration.current;
  state.submitting.current = true;
  state.setBusy(true);
  try {
    let server: ServerSummary;
    try {
      server = await options.adapter.create(request);
    } catch (failure) {
      recordServerCreateFailure(state, failure, request, generation);
      return;
    }
    recordServerCreateSuccess(options, state, server, generation);
  } finally {
    finishServerCreate(state, generation);
  }
}

function useCreateServerAttempt(options: CreateServerAttemptOptions) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  // Keep refs separate from this object: React Compiler can memoize object construction
  // and skip hooks in its properties on updates, shifting the later effect's hook slot.
  const submitting = useRef(false);
  const mounted = useRef(true);
  const sessionGeneration = useRef(0);
  const sessionIdentity = useRef<SessionIdentityKey | undefined>(undefined);
  const snapshot = useRef<CreateServerInput | undefined>(undefined);
  const uncertainOutcome = useRef(false);
  const state: CreateServerAttemptState = {
    submitting,
    mounted,
    sessionGeneration,
    sessionIdentity,
    snapshot,
    uncertainOutcome,
    setError,
    setBusy,
    setUncertain,
  };
  useCreateServerSessionLifecycle(state);
  return {
    error,
    busy,
    uncertain,
    canEdit: () => !state.submitting.current && !state.snapshot.current,
    clearError: () => setError(''),
    submit: () => submitServerCreate(options, state),
  };
}

function updateServerCreateName(
  value: string,
  canEdit: CreateServerEditGuard,
  setName: StateSetter<string>,
  setNameError: StateSetter<string | undefined>,
): void {
  if (!canEdit.canEdit()) return;
  setName(value);
  setNameError(undefined);
  canEdit.clearError();
}

function updateServerCreateIcon(
  value: ServerIconUpload | undefined,
  canEdit: CreateServerEditGuard,
  setIcon: StateSetter<ServerIconUpload | undefined>,
  setIconError: StateSetter<string | undefined>,
): void {
  if (!canEdit.canEdit()) return;
  setIcon(value);
  setIconError(undefined);
  canEdit.clearError();
}

function rejectServerCreateIcon(
  message: string,
  canEdit: CreateServerEditGuard,
  setIcon: StateSetter<ServerIconUpload | undefined>,
  setIconError: StateSetter<string | undefined>,
): void {
  if (!canEdit.canEdit()) return;
  setIcon(undefined);
  setIconError(message);
  canEdit.clearError();
}

export function useCreateServer(
  onCreated: (server: ServerSummary) => void,
  adapter: ServersAdapter = mockServersAdapter,
  createRequestId: () => string = createServerRequestId,
) {
  const [name, setName] = useState('');
  const [icon, setIconState] = useState<ServerIconUpload>();
  const [nameError, setNameError] = useState<string>();
  const [iconError, setIconError] = useState<string>();
  const attempt = useCreateServerAttempt({
    form: { name, icon, iconError },
    adapter,
    createRequestId,
    onCreated,
    setNameError,
    setIconError,
  });

  return {
    name,
    setName: (value: string) =>
      updateServerCreateName(value, attempt, setName, setNameError),
    icon,
    setIcon: (value: ServerIconUpload | undefined) =>
      updateServerCreateIcon(value, attempt, setIconState, setIconError),
    nameError,
    iconError,
    rejectIconSelection: (message: string) =>
      rejectServerCreateIcon(message, attempt, setIconState, setIconError),
    error: attempt.error,
    busy: attempt.busy,
    uncertain: attempt.uncertain,
    submit: attempt.submit,
  };
}

/** Create directly in the selected category using the existing channel contract.
 * Omitting categoryId retains General placement for existing callers. Creation
 * includes placement in one request, so a failure cannot leave a newly created
 * channel waiting for a second, separately authorized move.
 */
export function useCreateChannel(
  serverId: string,
  onCreated: (channel: ServerChannel) => void,
  adapter: ServersAdapter = mockServersAdapter,
  categoryId?: string,
) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ChannelKind>('text');
  const [topic, setTopic] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [topicError, setTopicError] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit() {
    if (submitting.current) return;
    const invalidName = validateChannelName(name);
    const invalidTopic = validateChannelTopic(topic);
    setNameError(invalidName);
    setTopicError(invalidTopic);
    setError('');
    if (invalidName || invalidTopic) return;
    submitting.current = true;
    setBusy(true);
    try {
      const channel = await adapter.createChannel(serverId, {
        name,
        kind,
        topic,
        ...(categoryId ? { categoryId } : {}),
      });
      if (mounted.current) onCreated(channel);
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return {
    name,
    setName,
    kind,
    setKind,
    topic,
    setTopic,
    nameError,
    topicError,
    error,
    busy,
    submit,
  };
}

export function useCreateCategory(
  serverId: string,
  onCreated: (category: ServerCategory) => void,
  adapter: ServersAdapter = mockServersAdapter,
) {
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit() {
    if (submitting.current) return;
    const invalid = validateCategoryName(name);
    setNameError(invalid);
    setError('');
    if (invalid) return;
    submitting.current = true;
    setBusy(true);
    try {
      const category = await adapter.createCategory(serverId, name);
      if (mounted.current) onCreated(category);
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { name, setName, nameError, error, busy, submit };
}

/**
 * Sends one placement command with the version visible in navigation.  A
 * placement response can race with another editor, so errors deliberately keep
 * the displayed grouping for the caller to refresh instead of retrying a PATCH.
 */
export function useMoveChannel(
  serverId: string,
  channel: ServerChannel,
  onMoved: (channel: ServerChannel) => void,
  adapter: ServersAdapter = mockServersAdapter,
) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const moving = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function move(categoryId: string | null) {
    if (moving.current) return;
    if (!Number.isInteger(channel.version) || channel.version < 1) {
      setError('Actualizá la lista antes de mover este canal.');
      return;
    }
    moving.current = true;
    setBusy(true);
    setError('');
    try {
      const moved = await adapter.moveChannel(
        serverId,
        channel.id,
        categoryId,
        channel.version,
      );
      if (mounted.current) onMoved(moved);
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      moving.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { error, busy, move };
}

/**
 * Serialize one server-wide ordering command against the visible revision.
 *
 * The hook never changes the local collection. A successful acknowledgement is
 * handed back to the platform, which must reload authoritative navigation before
 * presenting the new order. Failed or uncertain writes retain the old snapshot
 * and require an explicit refresh instead of guessing whether Servers committed.
 */
export function useReorderNavigation(
  server: ServerDetail | undefined,
  onCommitted: (result: ReorderNavigationResult) => void,
  adapter: ServersAdapter = mockServersAdapter,
) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const moving = useRef(false);
  const mounted = useRef(true);
  const serverId = useRef(server?.id);
  const committed = useRef(onCommitted);
  serverId.current = server?.id;
  committed.current = onCommitted;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => setError(''), [server?.id]);

  async function reorder(move: NavigationOrderMove) {
    if (moving.current) return;
    if (!server || !isNavigationOrderVersion(server.orderVersion)) {
      setError('Actualizá la lista antes de cambiar el orden.');
      return;
    }
    if (!Number.isInteger(move.position) || move.position < 0) {
      setError('Esa posición ya no está disponible. Actualizá la lista.');
      return;
    }
    const scope = server.id;
    moving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await adapter.reorderNavigation(scope, {
        ...move,
        orderVersion: server.orderVersion,
      });
      if (mounted.current && serverId.current === scope) {
        committed.current(result);
      }
    } catch (failure) {
      if (mounted.current && serverId.current === scope) {
        setError(serverErrorMessage(failure));
      }
    } finally {
      moving.current = false;
      if (mounted.current && serverId.current === scope) setBusy(false);
    }
  }

  return { error, busy, reorder, clearError: () => setError('') };
}

/** Requires a typed channel name before sending one destructive request.
 * The UI hint may be stale, so Servers still authorizes and compares the name.
 * An uncertain network result is left for the user to inspect; no automatic
 * retry can turn an accepted deletion into a confusing second 404 response.
 */
export function useDeleteChannel(
  serverId: string,
  channel: ServerChannel,
  onDeleted: () => void,
  adapter: ServersAdapter = mockServersAdapter,
) {
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit() {
    if (submitting.current) return;
    if (confirmation !== channel.name) {
      setError('Escribí el nombre exacto del canal para confirmar.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await adapter.deleteChannel(serverId, channel.id, confirmation);
      if (mounted.current) onDeleted();
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return { confirmation, setConfirmation, error, busy, submit };
}

export function useUpdateChannel(
  serverId: string,
  channel: ServerChannel,
  onUpdated: (channel: ServerChannel) => void,
  adapter: ServersAdapter = mockServersAdapter,
) {
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic ?? '');
  const [nameError, setNameError] = useState<string>();
  const [topicError, setTopicError] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit() {
    if (submitting.current) return;
    const invalidName = validateChannelName(name);
    const invalidTopic = validateChannelTopic(topic);
    setNameError(invalidName);
    setTopicError(invalidTopic);
    setError('');
    if (invalidName || invalidTopic) return;
    const input: UpdateChannelInput = {
      version: channel.version ?? 1,
      ...(name !== channel.name ? { name } : {}),
      ...(topic !== (channel.topic ?? '') ? { topic } : {}),
    };
    if (input.name === undefined && input.topic === undefined) {
      setError('No hay cambios para guardar.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const updated = await adapter.updateChannel(serverId, channel.id, input);
      if (mounted.current) onUpdated(updated);
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return {
    name,
    setName,
    topic,
    setTopic,
    nameError,
    topicError,
    error,
    busy,
    submit,
  };
}
