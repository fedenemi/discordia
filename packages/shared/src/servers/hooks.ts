import { useCallback, useEffect, useRef, useState } from 'react';
import { mockServersAdapter } from './mockServersAdapter';
import {
  serverErrorMessage,
  validateChannelName,
  validateChannelTopic,
  validateServerName,
  type ChannelKind,
  type ServerChannel,
  type ServerDetail,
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

export function useServerList(adapter: ServersAdapter = mockServersAdapter) {
  return useServerResource(useCallback(() => adapter.list(), [adapter]));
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
