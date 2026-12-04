import type { MessageAttachmentUpload } from './attachmentUpload';
import { useMentionComposer } from './useMentionComposer';
import { validateMentionContent } from './mentionComposer';
import { useChannelMessageActions } from './useChannelMessageActions';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import {
  useResumableChannel,
  type SessionResumePoint,
} from '../auth/sessionExpiry';
import { useChannelMessageList } from './useChannelMessageList';
import {
  ChannelMessagesError,
  channelMessagesErrorMessage,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from './channelMessages';
import { mockChannelMessagesAdapter } from './mockChannelMessagesAdapter';
import { useChannelHistory } from './useChannelHistory';
import { useChannelReconnect } from './useChannelReconnect';
import type { ChannelReactionUpdate } from './channelReactions';

function createClientMessageId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID !== 'function') {
    throw new Error('Cryptographic UUID generation is unavailable.');
  }
  return randomUUID.call(globalThis.crypto);
}

type PendingMessage = Readonly<{
  destination: string;
  content: string;
  clientMessageId: string;
  attachmentIds?: readonly string[];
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
  setRetryable: (retryable: boolean) => void;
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
    // Only a lost transport is worth reconnecting by itself; a refusal or a
    // missing channel would be refused again.
    args.setRetryable(
      failure instanceof ChannelMessagesError &&
        (failure.code === 'connection' || failure.code === 'delivery_failed'),
    );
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
  receiveReaction: (update: ChannelReactionUpdate) => void;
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
    onReaction(update) {
      if (!args.isCurrent() || args.lifecycle.terminal) return;
      args.receiveReaction(update);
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
  captureAdmission: () => void;
  receive: (message: ChannelMessage) => void;
  receiveReaction: (update: ChannelReactionUpdate) => void;
  invalidateSend: () => void;
  connection: ConnectionHolder;
  lifecycleRef: LifecycleRef;
  terminalRef: TerminalRef;
  setStatus: (status: ChannelConnectionStatus) => void;
  setError: (error: string) => void;
  setForbidden: (forbidden: boolean) => void;
  setRetryable: (retryable: boolean) => void;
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
  args.setRetryable(false);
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
    setRetryable: args.setRetryable,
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
    receiveReaction: args.receiveReaction,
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
  args.captureAdmission();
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
  captureAdmission: () => void,
  receive: (message: ChannelMessage) => void,
  receiveReaction: (update: ChannelReactionUpdate) => void,
  invalidateSend: () => void,
) {
  const [status, setStatus] = useState<ChannelConnectionStatus>('connecting');
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [retryable, setRetryable] = useState(false);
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
        captureAdmission,
        receive,
        receiveReaction,
        invalidateSend,
        connection,
        lifecycleRef,
        terminalRef,
        setStatus,
        setError,
        setForbidden,
        setRetryable,
      }),
    [
      adapter,
      attempt,
      channelId,
      getRecoveryCursor,
      captureAdmission,
      invalidateSend,
      receive,
      receiveReaction,
      serverId,
    ],
  );

  const retry = useCallback(() => {
    // A denial is current at the old connection, not a permanent client-side ban.
    // Replacing the socket asks Communications to consult Servers again after an
    // unmute or expiry without granting any local authorization.
    setStatus('connecting');
    setForbidden(false);
    setError('');
    setAttempt((value) => value + 1);
  }, []);
  return {
    connection,
    status,
    error,
    forbidden,
    retryable,
    retry,
    ...feedback,
  };
}

function useMessageDraft(channel: SessionResumePoint, destination: string) {
  const composer = useMentionComposer(destination);
  const [draftError, setDraftError] = useState('');
  const pending = useRef<PendingMessage | undefined>(undefined);
  useEffect(() => {
    pending.current = undefined;
    setDraftError('');
  }, [destination]);
  function setDraft(value: string, cursor?: number) {
    composer.setText(value, cursor);
    setDraftError('');
  }
  // The draft's owner is the one place both clients share, so an expired
  // session keeps this channel and what was typed without platform code.
  useResumableChannel(channel, composer.text, setDraft);
  function completeSend(target: string, clientMessageId: string) {
    if (
      target !== destination ||
      pending.current?.clientMessageId !== clientMessageId
    )
      return;
    if (pending.current.content === composer.serialized) composer.clear();
    pending.current = undefined;
    setDraftError('');
  }
  return {
    ...composer,
    draft: composer.text,
    draftError,
    setDraft,
    setDraftError,
    pending,
    completeSend,
  };
}

function useSendAttempt() {
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const invalidate = useCallback(() => {
    controllerRef.current?.abort();
    generationRef.current += 1;
    if (sendingRef.current) {
      sendingRef.current = false;
      setSending(false);
    }
  }, []);
  const begin = useCallback(() => {
    if (sendingRef.current) return undefined;
    controllerRef.current = new AbortController();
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
    signal: () => controllerRef.current!.signal,
  };
}

async function executeChannelSend(args: {
  connection: ChannelMessagesConnection;
  command: SendChannelMessage;
  isCurrent: () => boolean;
  onPersisted: (message: ChannelMessage) => void;
  onCommandFailure: (failure: unknown) => void;
  onSendForbidden: () => void;
  onRejected?: () => void;
  failConnection: (failure: unknown) => void;
}) {
  try {
    const persisted = await args.connection.send(args.command);
    if (!args.isCurrent()) return;
    if (
      persisted.serverId !== args.command.serverId ||
      persisted.channelId !== args.command.channelId ||
      persisted.clientMessageId !== args.command.clientMessageId ||
      (args.command.attachmentIds !== undefined &&
        !persisted.deletedAt &&
        JSON.stringify(persisted.attachments?.map((file) => file.id) ?? []) !==
          JSON.stringify(args.command.attachmentIds))
    ) {
      args.failConnection(new ChannelMessagesError('', 'unavailable'));
      return;
    }
    args.onPersisted(persisted);
  } catch (failure) {
    if (!args.isCurrent()) return;
    if (
      failure instanceof ChannelMessagesError &&
      [
        'validation',
        'forbidden',
        'not_found',
        'forbidden_word',
        'message_filter_unavailable',
        'mentions_unavailable',
      ].includes(failure.code)
    )
      args.onRejected?.();
    if (
      failure instanceof ChannelMessagesError &&
      failure.code === 'connection'
    ) {
      args.failConnection(failure);
    } else if (
      failure instanceof ChannelMessagesError &&
      failure.code === 'forbidden'
    ) {
      args.onSendForbidden();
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
    previous.content === args.draft.serialized &&
    !previous.attachmentIds?.length
      ? previous.clientMessageId
      : args.generateClientMessageId();
  args.draft.pending.current = {
    destination: args.destination,
    content: args.draft.serialized,
    clientMessageId,
  };
  return {
    serverId: args.serverId,
    channelId: args.channelId,
    clientMessageId,
    content: args.draft.serialized,
  };
}

type ChannelSendContext = {
  serverId: string;
  channelId: string;
  destination: string;
  destinationRef: { current: string };
  generateClientMessageId: () => string;
  messages: ReturnType<typeof useChannelMessageList>;
  draft: ReturnType<typeof useMessageDraft>;
  attempt: ReturnType<typeof useSendAttempt>;
  channel: ReturnType<typeof useChannelConnection>;
};

function prepareChannelSend(
  args: ChannelSendContext,
  upload?: MessageAttachmentUpload,
) {
  if (args.attempt.sending || args.channel.forbidden) return;
  if (
    upload &&
    (upload.destination.channel_id !== args.channelId ||
      upload.destination.recipient_id !== undefined)
  ) {
    args.draft.setDraftError('El adjunto pertenece a otra conversación.');
    return;
  }
  const invalid = validateMentionContent(
    upload?.content ?? args.draft.serialized,
    upload?.getSnapshot().files.length,
  );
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

/** Bind file reservations to the same immutable command used for retries.
 * A route/connection change during HTTP upload must never emit a socket command.
 */
async function prepareChannelCommand(
  args: ChannelSendContext,
  upload: MessageAttachmentUpload,
  isCurrent: () => boolean,
): Promise<SendChannelMessage | undefined> {
  const input = await upload.prepare(args.attempt.signal());
  if (!isCurrent()) return;
  args.draft.pending.current = {
    destination: args.destination,
    content: input.content,
    clientMessageId: input.clientMessageId,
    attachmentIds: input.attachmentIds,
  };
  return { serverId: args.serverId, channelId: args.channelId, ...input };
}

/** Upload before emitting one correlated command; preserve uncertain attempts. */
async function sendChannelMessage(
  args: ChannelSendContext,
  upload?: MessageAttachmentUpload,
) {
  if (upload?.getSnapshot().state === 'confirmed') return;
  if (
    upload?.getSnapshot().state === 'submitted' &&
    upload.destination.channel_id === args.channelId &&
    args.messages
      .representedMessages()
      .some(
        (message) =>
          message.own && message.clientMessageId === upload.clientMessageId,
      )
  ) {
    upload.confirm();
    args.draft.completeSend(args.destination, upload.clientMessageId);
    return;
  }
  const prepared = prepareChannelSend(args, upload);
  if (!prepared) return;
  const isCurrent = () =>
    args.attempt.isCurrent(prepared.generation) &&
    args.destinationRef.current === args.destination;

  try {
    const command = upload
      ? await prepareChannelCommand(args, upload, isCurrent)
      : createSendCommand(args);
    if (!command) return;
    upload?.markSubmitted();
    await executeChannelSend({
      connection: prepared.connection,
      command,
      isCurrent,
      onPersisted(message) {
        upload?.confirm();
        args.messages.receive(message);
        args.draft.completeSend(args.destination, command.clientMessageId);
      },
      onRejected: () => upload?.markRejected(),
      onCommandFailure: args.channel.reportCommandFailure,
      onSendForbidden: () =>
        args.draft.setDraftError(
          'No tenés permiso para enviar mensajes en este canal.',
        ),
      failConnection: args.channel.failConnection,
    });
  } catch (failure) {
    if (isCurrent()) args.channel.reportCommandFailure(failure);
  } finally {
    args.attempt.finish(prepared.generation);
  }
}

function useChannelMessageSender(
  serverId: string,
  channelId: string,
  destination: string,
  generateClientMessageId: () => string,
  messages: ReturnType<typeof useChannelMessageList>,
  draft: ReturnType<typeof useMessageDraft>,
  attempt: ReturnType<typeof useSendAttempt>,
  channel: ReturnType<typeof useChannelConnection>,
) {
  const destinationRef = useRef(destination);
  destinationRef.current = destination;
  return (upload?: MessageAttachmentUpload) =>
    sendChannelMessage(
      {
        serverId,
        channelId,
        destination,
        generateClientMessageId,
        destinationRef,
        messages,
        draft,
        attempt,
        channel,
      },
      upload,
    );
}

/** Capture before subscribe replay can introduce rows outside the recovery snapshot. */
function useAdmissionSnapshot(read: () => readonly ChannelMessage[]) {
  const represented = useRef<readonly ChannelMessage[]>([]);
  const capture = useCallback(() => {
    represented.current = read();
  }, [read]);
  const snapshot = useCallback(() => represented.current, []);
  return { capture, read: snapshot };
}

export function useChannelMessages(
  serverId: string,
  channelId: string,
  adapter: ChannelMessagesAdapter = mockChannelMessagesAdapter,
  generateClientMessageId: () => string = createClientMessageId,
  options: Readonly<{
    canManageMessages?: boolean;
    refreshNavigation?: () => void;
    /** Waits before each automatic reconnection; empty disables them. */
    reconnectDelaysMs?: readonly number[];
  }> = {},
) {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const scope = JSON.stringify([
    session.session?.identity.userId ?? session.user?.email,
    session.session?.identity.sessionId,
  ]);
  const messages = useChannelMessageList(serverId, channelId, scope);
  const admission = useAdmissionSnapshot(messages.representedMessages);
  const destination = messages.destination;
  const draft = useMessageDraft({ serverId, channelId }, destination);
  const attempt = useSendAttempt();
  const channel = useChannelConnection(
    serverId,
    channelId,
    adapter,
    messages.getRecoveryCursor,
    admission.capture,
    messages.receive,
    messages.receiveReaction,
    attempt.invalidate,
  );
  const reconnect = useChannelReconnect(
    channel,
    serverId,
    destination,
    options.reconnectDelaysMs,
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
    representedMessages: messages.representedMessages,
    representedOnAdmission: admission.read,
    reconcileHistory: messages.reconcileHistory,
  });
  const actions = useChannelMessageActions({
    destination,
    messages: messages.messages,
    connection: channel.connection,
    status: channel.status,
    historyReady: history.historyReady,
    isSending: attempt.isSending,
    receive: messages.receive,
    failConnection: channel.failConnection,
    refreshHistory: history.refreshHistory,
    receiveReaction: messages.receiveReaction,
    generateRequestId: generateClientMessageId,
    canManageMessages: options.canManageMessages,
    refreshNavigation: options.refreshNavigation,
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
    ...actions,
    messages: messages.messages,
    contiguousSequence: history.historyReady
      ? messages.getRecoveryCursor()
      : undefined,
    draft: draft.draft,
    mentionComposer: draft,
    setDraft: draft.setDraft,
    draftError: draft.draftError,
    error: reconnect.error,
    status: reconnect.status,
    /** A lost connection is being retried without the user's intervention. */
    reconnecting: reconnect.reconnecting,
    sending: attempt.sending,
    forbidden: channel.forbidden,
    loadingHistory: history.loadingHistory,
    historyError: history.historyError,
    hasPrevious: history.hasPrevious,
    historyReady: history.historyReady,
    loadPrevious: history.loadPrevious,
    retryHistory: history.retryHistory,
    send: () => (actions.isMutating() ? Promise.resolve() : send()),
    sendAttachments: (upload: MessageAttachmentUpload) =>
      actions.isMutating() ? Promise.resolve() : send(upload),
    retry: reconnect.retry,
  };
}
