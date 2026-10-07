import { useChannelMessageEdit } from './useChannelMessageEdit';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChannelMessagesError,
  channelMessagesErrorMessage,
  mergeChannelMessage,
  validateChannelMessage,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from './channelMessages';
import { mockChannelMessagesAdapter } from './mockChannelMessagesAdapter';
import { useChannelHistory } from './useChannelHistory';

function createClientMessageId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID !== 'function') {
    throw new Error('Cryptographic UUID generation is unavailable.');
  }
  return randomUUID.call(globalThis.crypto);
}

type ScopedMessages = Readonly<{
  destination: string;
  messages: readonly ChannelMessage[];
}>;

type PendingMessage = Readonly<{
  destination: string;
  content: string;
  clientMessageId: string;
}>;

type ConnectionLifecycle = {
  active: boolean;
  terminal: boolean;
  socketConnected: boolean;
  connectResolved: boolean;
  abortController: AbortController;
};

type TerminalStatus = Extract<ChannelConnectionStatus, 'error' | 'closed'>;
type TerminalTransition = (status: TerminalStatus, failure: unknown) => void;
type ConnectionHolder = { current: ChannelMessagesConnection | undefined };

function useScopedMessageList(serverId: string, channelId: string) {
  const destination = JSON.stringify([serverId, channelId]);
  const [state, setState] = useState<ScopedMessages>(() => ({
    destination,
    messages: [],
  }));
  const currentRef = useRef(state);
  const historyBaseRef = useRef<{ destination: string; sequence?: number }>({
    destination,
  });
  if (currentRef.current.destination !== destination) {
    currentRef.current = { destination, messages: [] };
    historyBaseRef.current = { destination };
  }
  const receive = useCallback(
    (message: ChannelMessage) => {
      if (message.serverId !== serverId || message.channelId !== channelId) {
        return;
      }
      const next = {
        destination,
        messages: mergeChannelMessage(currentRef.current.messages, message),
      };
      currentRef.current = next;
      setState(next);
    },
    [channelId, destination, serverId],
  );
  const markHistoryLoaded = useCallback(
    (page: readonly ChannelMessage[]) => {
      historyBaseRef.current = {
        destination,
        sequence: page.length ? page[0].sequence - 1 : 0,
      };
    },
    [destination],
  );
  const getRecoveryCursor = useCallback(() => {
    const base = historyBaseRef.current;
    if (base.destination !== destination || base.sequence === undefined) {
      return undefined;
    }
    let contiguous = base.sequence;
    for (const message of currentRef.current.messages) {
      if (message.sequence === contiguous + 1) contiguous = message.sequence;
    }
    return contiguous > 0 ? contiguous : undefined;
  }, [destination]);
  const oldestSequence = useCallback(
    () => currentRef.current.messages[0]?.sequence,
    [destination],
  );
  return {
    destination,
    oldestSequence,
    messages: state.destination === destination ? state.messages : [],
    receive,
    markHistoryLoaded,
    getRecoveryCursor,
  };
}

function closeCurrentConnection(connection: ConnectionHolder) {
  const opened = connection.current;
  connection.current = undefined;
  opened?.close();
}

function createTerminalTransition(args: {
  lifecycle: ConnectionLifecycle;
  isCurrent: () => boolean;
  connection: ConnectionHolder;
  invalidateSend: () => void;
  setStatus: (status: ChannelConnectionStatus) => void;
  setError: (error: string) => void;
  setForbidden: (forbidden: boolean) => void;
}): TerminalTransition {
  return (status, failure) => {
    if (!args.isCurrent() || args.lifecycle.terminal) return;
    args.lifecycle.terminal = true;
    args.lifecycle.abortController.abort();
    args.lifecycle.socketConnected = false;
    args.lifecycle.connectResolved = false;
    args.invalidateSend();
    args.setStatus(status);
    args.setError(channelMessagesErrorMessage(failure));
    if (
      failure instanceof ChannelMessagesError &&
      failure.code === 'forbidden'
    ) {
      args.setForbidden(true);
    }
    closeCurrentConnection(args.connection);
  };
}

function createConnectionListener(args: {
  lifecycle: ConnectionLifecycle;
  isCurrent: () => boolean;
  publishReady: () => void;
  setConnecting: () => void;
  terminate: TerminalTransition;
  receive: (message: ChannelMessage) => void;
}): ChannelMessagesListener {
  return {
    onStatus(status) {
      if (!args.isCurrent() || args.lifecycle.terminal) return;
      if (status === 'connected') {
        args.lifecycle.socketConnected = true;
        args.publishReady();
      } else if (status === 'error' || status === 'closed') {
        args.terminate(status, new ChannelMessagesError('', 'connection'));
      } else {
        args.lifecycle.socketConnected = false;
        args.setConnecting();
      }
    },
    onMessage(message) {
      if (!args.isCurrent() || args.lifecycle.terminal) return;
      args.receive(message);
    },
    onError(failure) {
      args.terminate('error', failure);
    },
  };
}

type LifecycleRef = { current: ConnectionLifecycle | undefined };
type TerminalRef = { current: TerminalTransition };
type LifecycleConfig = {
  serverId: string;
  channelId: string;
  adapter: ChannelMessagesAdapter;
  getRecoveryCursor: () => number | undefined;
  receive: (message: ChannelMessage) => void;
  invalidateSend: () => void;
  connection: ConnectionHolder;
  lifecycleRef: LifecycleRef;
  terminalRef: TerminalRef;
  setStatus: (status: ChannelConnectionStatus) => void;
  setError: (error: string) => void;
  setForbidden: (forbidden: boolean) => void;
};
type LifecycleRuntime = {
  lifecycle: ConnectionLifecycle;
  isCurrent: () => boolean;
  terminate: TerminalTransition;
  publishReady: () => void;
  listener: ChannelMessagesListener;
};

function initializeConnectionLifecycle(
  args: LifecycleConfig,
): LifecycleRuntime {
  const lifecycle: ConnectionLifecycle = {
    active: true,
    terminal: false,
    socketConnected: false,
    connectResolved: false,
    abortController: new AbortController(),
  };
  args.lifecycleRef.current = lifecycle;
  args.setStatus('connecting');
  args.setError('');
  args.setForbidden(false);
  args.invalidateSend();

  const isCurrent = () =>
    lifecycle.active && args.lifecycleRef.current === lifecycle;
  const terminate = createTerminalTransition({
    lifecycle,
    isCurrent,
    connection: args.connection,
    invalidateSend: args.invalidateSend,
    setStatus: args.setStatus,
    setError: args.setError,
    setForbidden: args.setForbidden,
  });
  args.terminalRef.current = terminate;
  const publishReady = () => {
    if (
      isCurrent() &&
      !lifecycle.terminal &&
      lifecycle.socketConnected &&
      lifecycle.connectResolved
    ) {
      args.setStatus('connected');
      args.setError('');
    }
  };
  const listener = createConnectionListener({
    lifecycle,
    isCurrent,
    publishReady,
    setConnecting: () => args.setStatus('connecting'),
    terminate,
    receive: args.receive,
  });
  return { lifecycle, isCurrent, terminate, publishReady, listener };
}

async function resolveConnection(
  args: LifecycleConfig,
  runtime: LifecycleRuntime,
) {
  try {
    const opened = await args.adapter.connect(
      {
        serverId: args.serverId,
        channelId: args.channelId,
        signal: runtime.lifecycle.abortController.signal,
        afterSequence: args.getRecoveryCursor(),
      },
      runtime.listener,
    );
    if (!runtime.isCurrent() || runtime.lifecycle.terminal) {
      opened.close();
      return;
    }
    args.connection.current = opened;
    runtime.lifecycle.connectResolved = true;
    runtime.publishReady();
  } catch (failure) {
    runtime.terminate('error', failure);
  }
}

function disposeConnectionLifecycle(
  args: LifecycleConfig,
  runtime: LifecycleRuntime,
) {
  runtime.lifecycle.active = false;
  runtime.lifecycle.terminal = true;
  runtime.lifecycle.abortController.abort();
  if (args.lifecycleRef.current === runtime.lifecycle) {
    args.lifecycleRef.current = undefined;
  }
  if (args.terminalRef.current === runtime.terminate) {
    args.terminalRef.current = () => {};
  }
  args.invalidateSend();
  closeCurrentConnection(args.connection);
}

function activateConnectionLifecycle(args: LifecycleConfig) {
  const runtime = initializeConnectionLifecycle(args);
  void resolveConnection(args, runtime);
  return () => disposeConnectionLifecycle(args, runtime);
}

function useConnectionFeedback(
  terminalRef: TerminalRef,
  setError: (error: string) => void,
  setForbidden: (forbidden: boolean) => void,
) {
  const failConnection = useCallback(
    (failure: unknown) => {
      terminalRef.current('error', failure);
    },
    [terminalRef],
  );
  const reportCommandFailure = useCallback(
    (failure: unknown) => {
      setError(channelMessagesErrorMessage(failure));
      if (
        failure instanceof ChannelMessagesError &&
        failure.code === 'forbidden'
      ) {
        setForbidden(true);
      }
    },
    [setError, setForbidden],
  );
  const reportNotReady = useCallback(
    () => setError('Esperá a que termine de conectarse el canal.'),
    [setError],
  );
  const clearError = useCallback(() => setError(''), [setError]);
  return { failConnection, reportCommandFailure, reportNotReady, clearError };
}

function useChannelConnection(
  serverId: string,
  channelId: string,
  adapter: ChannelMessagesAdapter,
  getRecoveryCursor: () => number | undefined,
  receive: (message: ChannelMessage) => void,
  invalidateSend: () => void,
) {
  const [status, setStatus] = useState<ChannelConnectionStatus>('connecting');
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<ChannelMessagesConnection | undefined>(undefined);
  const lifecycleRef = useRef<ConnectionLifecycle | undefined>(undefined);
  const terminalRef = useRef<TerminalTransition>(() => {});
  const feedback = useConnectionFeedback(terminalRef, setError, setForbidden);

  useEffect(
    () =>
      activateConnectionLifecycle({
        serverId,
        channelId,
        adapter,
        getRecoveryCursor,
        receive,
        invalidateSend,
        connection,
        lifecycleRef,
        terminalRef,
        setStatus,
        setError,
        setForbidden,
      }),
    [
      adapter,
      attempt,
      channelId,
      getRecoveryCursor,
      invalidateSend,
      receive,
      serverId,
    ],
  );

  const retry = useCallback(() => {
    // A denial is current at the old connection, not a permanent client-side ban.
    // Replacing the socket asks Communications to consult Servers again after an
    // unmute or expiry without granting any local authorization.
    setForbidden(false);
    setError('');
    setAttempt((value) => value + 1);
  }, []);
  return {
    connection,
    status,
    error,
    forbidden,
    retry,
    ...feedback,
  };
}

function useMessageDraft(destination: string) {
  const [draft, setDraftValue] = useState('');
  const [draftError, setDraftError] = useState('');
  const pending = useRef<PendingMessage | undefined>(undefined);

  useEffect(() => {
    pending.current = undefined;
  }, [destination]);

  function setDraft(value: string) {
    if (
      pending.current &&
      (pending.current.content !== value ||
        pending.current.destination !== destination)
    ) {
      pending.current = undefined;
    }
    setDraftValue(value);
    setDraftError('');
  }

  function completeSend(target: string, clientMessageId: string) {
    if (
      target !== destination ||
      pending.current?.clientMessageId !== clientMessageId
    ) {
      return;
    }
    pending.current = undefined;
    setDraftValue('');
    setDraftError('');
  }

  return { draft, draftError, setDraft, setDraftError, pending, completeSend };
}

function useSendAttempt() {
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const generationRef = useRef(0);
  const invalidate = useCallback(() => {
    generationRef.current += 1;
    if (sendingRef.current) {
      sendingRef.current = false;
      setSending(false);
    }
  }, []);
  const begin = useCallback(() => {
    if (sendingRef.current) return undefined;
    sendingRef.current = true;
    setSending(true);
    generationRef.current += 1;
    return generationRef.current;
  }, []);
  const isCurrent = useCallback(
    (generation: number) => generationRef.current === generation,
    [],
  );
  const finish = useCallback((generation: number) => {
    if (generationRef.current !== generation) return;
    sendingRef.current = false;
    setSending(false);
  }, []);
  return {
    sending,
    invalidate,
    begin,
    isCurrent,
    finish,
    isSending: () => sendingRef.current,
  };
}

async function executeChannelSend(args: {
  connection: ChannelMessagesConnection;
  command: SendChannelMessage;
  isCurrent: () => boolean;
  onPersisted: (message: ChannelMessage) => void;
  onCommandFailure: (failure: unknown) => void;
  failConnection: (failure: unknown) => void;
}) {
  try {
    const persisted = await args.connection.send(args.command);
    if (!args.isCurrent()) return;
    if (
      persisted.serverId !== args.command.serverId ||
      persisted.channelId !== args.command.channelId ||
      persisted.clientMessageId !== args.command.clientMessageId
    ) {
      args.failConnection(new ChannelMessagesError('', 'unavailable'));
      return;
    }
    args.onPersisted(persisted);
  } catch (failure) {
    if (!args.isCurrent()) return;
    if (
      failure instanceof ChannelMessagesError &&
      (failure.code === 'connection' || failure.code === 'forbidden')
    ) {
      args.failConnection(failure);
    } else {
      args.onCommandFailure(failure);
    }
  }
}

function createSendCommand(args: {
  serverId: string;
  channelId: string;
  destination: string;
  draft: ReturnType<typeof useMessageDraft>;
  generateClientMessageId: () => string;
}): SendChannelMessage {
  const previous = args.draft.pending.current;
  const clientMessageId =
    previous?.destination === args.destination &&
    previous.content === args.draft.draft
      ? previous.clientMessageId
      : args.generateClientMessageId();
  args.draft.pending.current = {
    destination: args.destination,
    content: args.draft.draft,
    clientMessageId,
  };
  return {
    serverId: args.serverId,
    channelId: args.channelId,
    clientMessageId,
    content: args.draft.draft,
  };
}

type ChannelSendContext = {
  serverId: string;
  channelId: string;
  destination: string;
  destinationRef: { current: string };
  generateClientMessageId: () => string;
  messages: ReturnType<typeof useScopedMessageList>;
  draft: ReturnType<typeof useMessageDraft>;
  attempt: ReturnType<typeof useSendAttempt>;
  channel: ReturnType<typeof useChannelConnection>;
};

function prepareChannelSend(args: ChannelSendContext) {
  if (args.attempt.sending || args.channel.forbidden) return;
  const invalid = validateChannelMessage(args.draft.draft);
  args.draft.setDraftError(invalid ?? '');
  args.channel.clearError();
  if (invalid) return;

  const opened = args.channel.connection.current;
  if (!opened || args.channel.status !== 'connected') {
    args.channel.reportNotReady();
    return;
  }
  const generation = args.attempt.begin();
  if (generation === undefined) return;
  return { connection: opened, generation };
}

async function sendChannelMessage(args: ChannelSendContext) {
  const prepared = prepareChannelSend(args);
  if (!prepared) return;
  const { connection, generation } = prepared;
  const sendDestination = args.destination;
  const isCurrent = () =>
    args.attempt.isCurrent(generation) &&
    args.destinationRef.current === sendDestination;

  try {
    const command = createSendCommand({
      serverId: args.serverId,
      channelId: args.channelId,
      destination: sendDestination,
      draft: args.draft,
      generateClientMessageId: args.generateClientMessageId,
    });
    await executeChannelSend({
      connection,
      command,
      isCurrent,
      onPersisted(message) {
        args.messages.receive(message);
        args.draft.completeSend(sendDestination, command.clientMessageId);
      },
      onCommandFailure: args.channel.reportCommandFailure,
      failConnection: args.channel.failConnection,
    });
  } catch (failure) {
    if (isCurrent()) args.channel.reportCommandFailure(failure);
  } finally {
    args.attempt.finish(generation);
  }
}

function useChannelMessageSender(
  serverId: string,
  channelId: string,
  destination: string,
  generateClientMessageId: () => string,
  messages: ReturnType<typeof useScopedMessageList>,
  draft: ReturnType<typeof useMessageDraft>,
  attempt: ReturnType<typeof useSendAttempt>,
  channel: ReturnType<typeof useChannelConnection>,
) {
  const destinationRef = useRef(destination);
  destinationRef.current = destination;
  return () =>
    sendChannelMessage({
      serverId,
      channelId,
      destination,
      generateClientMessageId,
      destinationRef,
      messages,
      draft,
      attempt,
      channel,
    });
}

export function useChannelMessages(
  serverId: string,
  channelId: string,
  adapter: ChannelMessagesAdapter = mockChannelMessagesAdapter,
  generateClientMessageId: () => string = createClientMessageId,
) {
  const destination = JSON.stringify([serverId, channelId]);
  const messages = useScopedMessageList(serverId, channelId);
  const draft = useMessageDraft(destination);
  const attempt = useSendAttempt();
  const channel = useChannelConnection(
    serverId,
    channelId,
    adapter,
    messages.getRecoveryCursor,
    messages.receive,
    attempt.invalidate,
  );
  const history = useChannelHistory({
    serverId,
    channelId,
    destination,
    adapter,
    status: channel.status,
    connection: channel.connection,
    receive: messages.receive,
    markHistoryLoaded: messages.markHistoryLoaded,
    oldestSequence: messages.oldestSequence,
  });
  const edit = useChannelMessageEdit({
    destination,
    messages: messages.messages,
    connection: channel.connection,
    status: channel.status,
    historyReady: history.historyReady,
    isSending: attempt.isSending,
    receive: messages.receive,
    failConnection: channel.failConnection,
  });
  const send = useChannelMessageSender(
    serverId,
    channelId,
    destination,
    generateClientMessageId,
    messages,
    draft,
    attempt,
    channel,
  );

  return {
    ...edit,
    messages: messages.messages.filter(
      (message) => message.content !== null && !message.deletedAt,
    ),
    contiguousSequence: history.historyReady
      ? messages.getRecoveryCursor()
      : undefined,
    draft: draft.draft,
    setDraft: draft.setDraft,
    draftError: draft.draftError,
    error: channel.error,
    status: channel.status,
    sending: attempt.sending,
    forbidden: channel.forbidden,
    loadingHistory: history.loadingHistory,
    historyError: history.historyError,
    hasPrevious: history.hasPrevious,
    historyReady: history.historyReady,
    loadPrevious: history.loadPrevious,
    retryHistory: history.retryHistory,
    send: () => (edit.isSaving() ? Promise.resolve() : send()),
    retry: channel.retry,
  };
}
