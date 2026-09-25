import { useCallback, useEffect, useRef, useState } from 'react';
import {
  channelMessagesErrorMessage,
  mergeChannelMessage,
  mergeChannelMessages,
  validateChannelMessage,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
} from './channelMessages';
import { mockChannelMessagesAdapter } from './mockChannelMessagesAdapter';

function createClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const hex = (length: number) =>
    Array.from({ length }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
}

/**
 * Resume after the last uninterrupted sequence in the loaded recent page.
 * A later live message can already be visible while an earlier one is missing;
 * resuming after the highest visible sequence would permanently skip that gap.
 * Older pages do not move this anchor because they precede the recent snapshot.
 */
function contiguousRecoverySequence(
  messages: readonly ChannelMessage[],
  historyAnchor: number | undefined,
): number | undefined {
  if (historyAnchor === undefined) return undefined;
  let sequence = historyAnchor - 1;
  for (const message of messages) {
    if (message.sequence < historyAnchor) continue;
    if (message.sequence > sequence + 1) break;
    sequence = message.sequence;
  }
  return sequence;
}

export function useChannelMessages(
  serverId: string,
  channelId: string,
  adapter: ChannelMessagesAdapter = mockChannelMessagesAdapter,
) {
  const [messages, setMessages] = useState<readonly ChannelMessage[]>([]);
  const [draft, setDraftValue] = useState('');
  const [draftError, setDraftError] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<ChannelConnectionStatus>('connecting');
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historyCursor, setHistoryCursor] = useState<string>();
  const [recoveredMessages, setRecoveredMessages] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<ChannelMessagesConnection | undefined>(undefined);
  const sendingRef = useRef(false);
  const messagesRef = useRef<readonly ChannelMessage[]>([]);
  const historyAnchorRef = useRef<number | undefined>(undefined);

  const updateMessages = useCallback(
    (
      update: (current: readonly ChannelMessage[]) => readonly ChannelMessage[],
    ) => {
      setMessages((current) => {
        const next = update(current);
        messagesRef.current = next;
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    messagesRef.current = [];
    historyAnchorRef.current = undefined;
    setMessages([]);
    setHistoryCursor(undefined);
    setHistoryError('');
    setLoadingHistory(true);
    setRecoveredMessages(0);
  }, [channelId, serverId]);

  useEffect(() => {
    let active = true;
    const afterSequence = contiguousRecoverySequence(
      messagesRef.current,
      historyAnchorRef.current,
    );
    let recovered = 0;
    const knownSequences = new Set(
      messagesRef.current.map(({ sequence }) => sequence),
    );
    connection.current?.close();
    connection.current = undefined;
    setStatus('connecting');
    setError('');
    if (afterSequence === undefined) setLoadingHistory(true);
    void adapter
      .connect(
        { serverId, channelId, afterSequence },
        {
          onStatus(next) {
            if (active) setStatus(next);
          },
          onMessage(message) {
            if (active) {
              if (
                afterSequence !== undefined &&
                message.sequence > afterSequence &&
                !knownSequences.has(message.sequence)
              ) {
                recovered += 1;
              }
              knownSequences.add(message.sequence);
              updateMessages((current) =>
                mergeChannelMessage(current, message),
              );
            }
          },
          onError(failure) {
            if (active) setError(channelMessagesErrorMessage(failure));
          },
        },
      )
      .then(
        async (opened) => {
          if (!active) {
            opened.close();
            return;
          }
          connection.current = opened;
          setRecoveredMessages(recovered);
          if (afterSequence !== undefined) return;
          setLoadingHistory(true);
          setHistoryError('');
          try {
            const page = await opened.loadHistory();
            if (!active) return;
            historyAnchorRef.current = page.messages[0]?.sequence ?? 1;
            updateMessages((current) =>
              mergeChannelMessages(current, page.messages),
            );
            setHistoryCursor(page.nextCursor);
          } catch (failure) {
            if (active) {
              setHistoryError(channelMessagesErrorMessage(failure));
            }
          } finally {
            if (active) setLoadingHistory(false);
          }
        },
        (failure: unknown) => {
          if (active) {
            setStatus('error');
            setError(channelMessagesErrorMessage(failure));
            setLoadingHistory(false);
          }
        },
      );
    return () => {
      active = false;
      connection.current?.close();
      connection.current = undefined;
    };
  }, [adapter, attempt, channelId, serverId, updateMessages]);

  async function loadPrevious() {
    if (loadingHistory || !historyCursor) return;
    const opened = connection.current;
    if (!opened) {
      setHistoryError('Esperá a que termine de conectarse el canal.');
      return;
    }
    setLoadingHistory(true);
    setHistoryError('');
    try {
      const page = await opened.loadHistory({ cursor: historyCursor });
      updateMessages((current) => mergeChannelMessages(current, page.messages));
      setHistoryCursor(page.nextCursor);
    } catch (failure) {
      setHistoryError(channelMessagesErrorMessage(failure));
    } finally {
      setLoadingHistory(false);
    }
  }

  function setDraft(value: string) {
    setDraftValue(value);
    setDraftError('');
  }

  async function send() {
    if (sendingRef.current) return;
    const invalid = validateChannelMessage(draft);
    setDraftError(invalid ?? '');
    setError('');
    if (invalid) return;
    const opened = connection.current;
    if (!opened || status !== 'connected') {
      setError('Esperá a que termine de conectarse el canal.');
      return;
    }

    sendingRef.current = true;
    setSending(true);
    try {
      const persisted = await opened.send({
        serverId,
        channelId,
        clientMessageId: createClientMessageId(),
        content: draft,
      });
      updateMessages((current) => mergeChannelMessage(current, persisted));
      setDraftValue('');
    } catch (failure) {
      setError(channelMessagesErrorMessage(failure));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return {
    messages,
    draft,
    setDraft,
    draftError,
    error,
    status,
    sending,
    loadingHistory,
    historyError,
    hasPrevious: historyCursor !== undefined,
    recoveredMessages,
    loadPrevious,
    send,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
  };
}
