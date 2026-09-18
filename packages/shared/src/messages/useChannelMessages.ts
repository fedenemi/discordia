import { useCallback, useEffect, useRef, useState } from 'react';
import {
  channelMessagesErrorMessage,
  mergeChannelMessage,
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

export function useChannelMessages(
  serverId: string,
  channelId: string,
  adapter: ChannelMessagesAdapter = mockChannelMessagesAdapter,
) {
  const [messages, setMessages] = useState<readonly ChannelMessage[]>([]);
  const [draft, setDraftValue] = useState('');
  const [draftError, setDraftError] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] =
    useState<ChannelConnectionStatus>('connecting');
  const [sending, setSending] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<ChannelMessagesConnection | undefined>(undefined);
  const sendingRef = useRef(false);

  useEffect(() => {
    let active = true;
    connection.current?.close();
    connection.current = undefined;
    setStatus('connecting');
    setError('');
    void adapter
      .connect(
        { serverId, channelId },
        {
          onStatus(next) {
            if (active) setStatus(next);
          },
          onMessage(message) {
            if (active) {
              setMessages((current) => mergeChannelMessage(current, message));
            }
          },
          onError(failure) {
            if (active) setError(channelMessagesErrorMessage(failure));
          },
        },
      )
      .then(
        (opened) => {
          if (active) connection.current = opened;
          else opened.close();
        },
        (failure: unknown) => {
          if (active) {
            setStatus('error');
            setError(channelMessagesErrorMessage(failure));
          }
        },
      );
    return () => {
      active = false;
      connection.current?.close();
      connection.current = undefined;
    };
  }, [adapter, attempt, channelId, serverId]);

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
      setMessages((current) => mergeChannelMessage(current, persisted));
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
    send,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
  };
}
