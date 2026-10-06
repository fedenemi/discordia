import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { mockServersAdapter } from './mockServersAdapter';
import {
  serverErrorMessage,
  validateCategoryName,
  validateChannelName,
  validateChannelTopic,
  validateServerName,
  type ChannelKind,
  type ServerCategory,
  type ServerChannel,
  type ServerDetail,
  type ServerPage,
  type ServerSummary,
  type ServersAdapter,
} from './servers';

/** Ignores stale reads after navigation and retains loaded content during retry. */
function useServerResource<T>(read: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void read().then(
      (value) => {
        if (active) {
          setData(value);
          setLoading(false);
        }
      },
      (failure: unknown) => {
        if (active) {
          setError(serverErrorMessage(failure));
          setLoading(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [read, attempt]);
  return {
    data,
    loading,
    error,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
  };
}

type ServerListState = Readonly<{
  data: readonly ServerSummary[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
}>;
type ServerListAction =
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

function reduceServerList(
  state: ServerListState,
  action: ServerListAction,
): ServerListState {
  switch (action.type) {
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

export function useServerList(adapter: ServersAdapter = mockServersAdapter) {
  const [state, dispatch] = useReducer(reduceServerList, initialServerList);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const morePending = useRef(false);
  const moreRequest = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    moreRequest.current += 1;
    morePending.current = false;
    dispatch({ type: 'begin' });
    void adapter.list().then(
      (page) => {
        if (generation.current === current) dispatch({ type: 'replace', page });
      },
      (failure: unknown) => {
        if (generation.current === current)
          dispatch({ type: 'failed', error: serverErrorMessage(failure) });
      },
    );
    return () => {
      generation.current += 1;
    };
  }, [adapter, attempt]);

  const loadMore = useCallback(async () => {
    if (!state.nextCursor || morePending.current) return;
    morePending.current = true;
    const current = generation.current;
    const request = ++moreRequest.current;
    dispatch({ type: 'moreBegin' });
    try {
      const page = await adapter.list(state.nextCursor);
      if (generation.current === current) dispatch({ type: 'append', page });
    } catch (failure) {
      if (generation.current === current)
        dispatch({ type: 'moreFailed', error: serverErrorMessage(failure) });
    } finally {
      if (moreRequest.current === request) morePending.current = false;
    }
  }, [adapter, state.nextCursor]);

  return {
    ...state,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
    loadMore,
  };
}

export function useServerDetail(
  id: string,
  adapter: ServersAdapter = mockServersAdapter,
) {
  return useServerResource(useCallback(() => adapter.open(id), [adapter, id]));
}

export function useCreateServer(
  onCreated: (server: ServerDetail) => void,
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
    const invalid = validateServerName(name);
    setNameError(invalid);
    setError('');
    if (invalid) return;
    submitting.current = true;
    setBusy(true);
    try {
      const server = await adapter.create(name);
      if (mounted.current) onCreated(server);
    } catch (failure) {
      if (mounted.current) setError(serverErrorMessage(failure));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { name, setName, nameError, error, busy, submit };
}

export function useCreateChannel(
  serverId: string,
  onCreated: (channel: ServerChannel) => void,
  adapter: ServersAdapter = mockServersAdapter,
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
