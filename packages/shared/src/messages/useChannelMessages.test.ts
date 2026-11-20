import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from './channelMessages';
import { useChannelMessages as useReconnectingChannelMessages } from './useChannelMessages';

/**
 * These tests pin what a single connection does when it ends. Automatic
 * reconnection would replace that connection underneath them, so it is turned
 * off here and covered by useChannelReconnect.test.tsx.
 */
const useChannelMessages: typeof useReconnectingChannelMessages = (
  serverId,
  channelId,
  adapter,
  generateClientMessageId,
  options,
) =>
  useReconnectingChannelMessages(
    serverId,
    channelId,
    adapter,
    generateClientMessageId,
    { reconnectDelaysMs: [], ...options },
  );

afterEach(cleanup);

function message(): ChannelMessage {
  return {
    id: 'message-1',
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'author-1',
    clientMessageId: 'client-1',
    sequence: 1,
    content: 'Hola',
    createdAt: '2026-09-18T20:00:00.000Z',
    own: true,
  };
}

function messageAt(sequence: number, channelId = 'channel-1'): ChannelMessage {
  return {
    ...message(),
    id: `message-${sequence}`,
    channelId,
    clientMessageId: `client-${sequence}`,
    sequence,
    content: `Mensaje ${sequence}`,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function persistedFor(command: SendChannelMessage, id: string): ChannelMessage {
  return {
    ...message(),
    id,
    serverId: command.serverId,
    channelId: command.channelId,
    clientMessageId: command.clientMessageId,
    content: command.content,
  };
}

function adapter(
  send = vi.fn(
    async (command: SendChannelMessage): Promise<ChannelMessage> => ({
      ...message(),
      clientMessageId: command.clientMessageId,
      content: command.content,
    }),
  ),
) {
  let listener: ChannelMessagesListener;
  const close = vi.fn();
  const connect = vi.fn(
    async (_context, nextListener: ChannelMessagesListener) => {
      listener = nextListener;
      nextListener.onStatus('connected');
      return { send, close };
    },
  );
  const service: ChannelMessagesAdapter = {
    loadHistory: async () => ({ messages: [] }),
    connect,
  };
  return {
    service,
    connect,
    send,
    close,
    emit: (incoming: ChannelMessage = message()) =>
      listener.onMessage(incoming),
    emitError: (failure: unknown) => listener.onError(failure),
  };
}

describe('useChannelMessages', () => {
  it('validates, sends once and deduplicates acknowledgement plus broadcast', async () => {
    const fixture = adapter();
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    await act(() => result.current.send());
    expect(fixture.send).not.toHaveBeenCalled();
    expect(result.current.draftError).toBeTruthy();
    act(() => result.current.setDraft('Hola'));
    await act(() => result.current.send());
    expect(fixture.send).toHaveBeenCalledOnce();
    expect(result.current.messages).toHaveLength(1);
    act(fixture.emit);
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.draft).toBe('');
  });

  it('waits for the socket status when the connection resolves first', async () => {
    const opening =
      deferred<Awaited<ReturnType<ChannelMessagesAdapter['connect']>>>();
    const send = vi.fn(async (command: SendChannelMessage) =>
      persistedFor(command, 'message-after-ready'),
    );
    let listener!: ChannelMessagesListener;
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi.fn((_context, nextListener) => {
        listener = nextListener;
        return opening.promise;
      }),
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    act(() => result.current.setDraft('Esperar ambas señales'));

    await act(async () => {
      opening.resolve({ send, close: vi.fn() });
      await opening.promise;
      await Promise.resolve();
    });
    expect(result.current.status).toBe('connecting');
    await act(() => result.current.send());
    expect(send).not.toHaveBeenCalled();

    act(() => listener.onStatus('connected'));
    expect(result.current.status).toBe('connected');
    await act(() => result.current.send());
    expect(send).toHaveBeenCalledOnce();
    expect(result.current.draft).toBe('');
  });

  it('retains the draft and opens a fresh permission decision after forbidden retry', async () => {
    const fixture = adapter(
      vi
        .fn()
        .mockRejectedValue(
          new ChannelMessagesError(
            'No tenés permiso para escribir acá.',
            'forbidden',
          ),
        ),
    );
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('No borrar'));
    await act(() => result.current.send());
    expect(result.current.error).toBe('No tenés permiso para usar este canal.');
    expect(result.current.draft).toBe('No borrar');
    expect(result.current.forbidden).toBe(true);
    expect(result.current.status).toBe('error');
    expect(fixture.close).toHaveBeenCalledOnce();
    await act(() => result.current.send());
    expect(fixture.send).toHaveBeenCalledOnce();
    act(() => result.current.retry());
    await waitFor(() => expect(fixture.connect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(result.current.forbidden).toBe(false);
    expect(result.current.draft).toBe('No borrar');
  });

  it('reuses the message identifier for an unchanged uncertain retry', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(
        new ChannelMessagesError('No llegó la confirmación.', 'unavailable'),
      )
      .mockRejectedValueOnce(
        new ChannelMessagesError('No llegó la confirmación.', 'unavailable'),
      )
      .mockResolvedValue(message());
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Reintento sin cambios'));

    await act(() => result.current.send());
    await act(() => result.current.send());
    const firstId = send.mock.calls[0]?.[0].clientMessageId;
    const retryId = send.mock.calls[1]?.[0].clientMessageId;
    expect(retryId).toBe(firstId);
    expect(result.current.draft).toBe('Reintento sin cambios');

    act(() => result.current.setDraft('Borrador editado'));
    await act(() => result.current.send());
    expect(send.mock.calls[2]?.[0].clientMessageId).not.toBe(firstId);
  });

  it('reuses the client UUID when an uncertain send is retried unchanged', async () => {
    const send = vi.fn(async (command: SendChannelMessage) => ({
      ...message(),
      clientMessageId: command.clientMessageId,
      content: command.content,
    }));
    send.mockRejectedValueOnce(
      new ChannelMessagesError('La conexión se cerró.', 'connection'),
    );
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Mismo mensaje'));

    await act(() => result.current.send());
    expect(result.current.draft).toBe('Mismo mensaje');
    expect(result.current.status).toBe('error');
    expect(result.current.sending).toBe(false);
    expect(fixture.close).toHaveBeenCalledOnce();
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('connected'));
    await act(() => result.current.send());

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].clientMessageId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(send.mock.calls[1][0].clientMessageId).toBe(
      send.mock.calls[0][0].clientMessageId,
    );
    expect(result.current.draft).toBe('');
  });

  it('releases a pending send on closure and ignores its late result after reconnect', async () => {
    const oldSendResult = deferred<ChannelMessage>();
    const newSendResult = deferred<ChannelMessage>();
    const listeners: ChannelMessagesListener[] = [];
    const oldSend = vi.fn(
      (_command: SendChannelMessage) => oldSendResult.promise,
    );
    const newSend = vi.fn(
      (_command: SendChannelMessage) => newSendResult.promise,
    );
    const oldClose = vi.fn();
    const connect = vi.fn(
      async (_context, listener: ChannelMessagesListener) => {
        listeners.push(listener);
        listener.onStatus('connected');
        return {
          send: listeners.length === 1 ? oldSend : newSend,
          close: listeners.length === 1 ? oldClose : vi.fn(),
        };
      },
    );
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect,
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Reintentar tras el cierre'));

    let oldAttempt!: Promise<void>;
    act(() => {
      oldAttempt = result.current.send();
    });
    expect(result.current.sending).toBe(true);
    act(() => listeners[0].onStatus('closed'));
    expect(result.current.status).toBe('closed');
    expect(result.current.sending).toBe(false);
    expect(result.current.draft).toBe('Reintentar tras el cierre');
    expect(oldClose).toHaveBeenCalledOnce();
    act(() => listeners[0].onMessage(message()));
    expect(result.current.messages).toHaveLength(0);

    act(() => result.current.retry());
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.status).toBe('connected'));

    let newAttempt!: Promise<void>;
    act(() => {
      newAttempt = result.current.send();
    });
    expect(newSend).toHaveBeenCalledOnce();
    expect(newSend.mock.calls[0][0].clientMessageId).toBe(
      oldSend.mock.calls[0][0].clientMessageId,
    );

    await act(async () => {
      oldSendResult.resolve(
        persistedFor(
          oldSend.mock.calls[0][0],
          'late-message-from-old-connection',
        ),
      );
      await oldAttempt;
    });
    expect(result.current.sending).toBe(true);
    expect(result.current.draft).toBe('Reintentar tras el cierre');
    expect(result.current.messages).toHaveLength(0);

    await act(async () => {
      newSendResult.resolve(
        persistedFor(newSend.mock.calls[0][0], 'message-from-new-connection'),
      );
      await newAttempt;
    });

    expect(result.current.messages.map(({ id }) => id)).toEqual([
      'message-from-new-connection',
    ]);
    expect(result.current.draft).toBe('');
  });

  it('closes a connection that resolves after a terminal status and ignores stale callbacks', async () => {
    const opening =
      deferred<Awaited<ReturnType<ChannelMessagesAdapter['connect']>>>();
    let listener!: ChannelMessagesListener;
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi.fn((_context, nextListener) => {
        listener = nextListener;
        return opening.promise;
      }),
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    const close = vi.fn();

    act(() => listener.onStatus('closed'));
    expect(result.current.status).toBe('closed');
    await act(async () => {
      opening.resolve({ send: vi.fn(), close });
      await opening.promise;
    });
    expect(close).toHaveBeenCalledOnce();
    act(() => {
      listener.onMessage(message());
      listener.onStatus('connected');
    });
    expect(result.current.status).toBe('closed');
    expect(result.current.messages).toHaveLength(0);
  });

  it('aborts a pending channel connection when the screen unmounts', () => {
    let signal: AbortSignal | undefined;
    const service: ChannelMessagesAdapter = {
      connect: vi.fn((context) => {
        signal = context.signal;
        return new Promise<ChannelMessagesConnection>(() => {});
      }),
    };
    const { unmount } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );

    const openingSignal = signal;
    unmount();
    expect(openingSignal).toBeDefined();
    expect(openingSignal?.aborted).toBe(true);
  });

  it('aborts pending connections when the channel changes or is retried', async () => {
    const signals: AbortSignal[] = [];
    const service: ChannelMessagesAdapter = {
      connect: vi.fn((context) => {
        if (context.signal) signals.push(context.signal);
        return new Promise<ChannelMessagesConnection>(() => {});
      }),
    };
    const { result, rerender, unmount } = renderHook(
      ({ channelId }: { channelId: string }) =>
        useChannelMessages('server-1', channelId, service),
      { initialProps: { channelId: 'channel-1' } },
    );

    const firstSignal = signals[0];
    rerender({ channelId: 'channel-2' });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(firstSignal?.aborted).toBe(true);

    const secondSignal = signals[1];
    act(() => result.current.retry());
    await waitFor(() => expect(signals).toHaveLength(3));
    expect(secondSignal?.aborted).toBe(true);
    unmount();
    expect(signals[2]?.aborted).toBe(true);
  });

  it('aborts the active connection attempt after a terminal failure', () => {
    let signal: AbortSignal | undefined;
    let listener!: ChannelMessagesListener;
    const service: ChannelMessagesAdapter = {
      connect: vi.fn((context, nextListener) => {
        signal = context.signal;
        listener = nextListener;
        return new Promise<ChannelMessagesConnection>(() => {});
      }),
    };
    const { result, unmount } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );

    act(() => listener.onStatus('error'));
    expect(signal?.aborted).toBe(true);
    expect(result.current.status).toBe('error');
    unmount();
  });

  it('closes once on error, preserves the first safe feedback and ignores late events', async () => {
    let listener!: ChannelMessagesListener;
    const close = vi.fn(() => listener.onStatus('closed'));
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [] }),
      connect: vi.fn(async (_context, nextListener) => {
        listener = nextListener;
        nextListener.onStatus('connected');
        return { send: vi.fn(), close };
      }),
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Conservar borrador'));

    act(() => listener.onError(new Error('private transport detail')));
    expect(close).toHaveBeenCalledOnce();
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(
      'No pudimos completar la operación. Intentá nuevamente.',
    );
    expect(result.current.draft).toBe('Conservar borrador');

    act(() => {
      listener.onStatus('closed');
      listener.onStatus('connected');
      listener.onMessage(message());
    });
    expect(close).toHaveBeenCalledOnce();
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(
      'No pudimos completar la operación. Intentá nuevamente.',
    );
    expect(result.current.messages).toHaveLength(0);
  });

  it.each(['serverId', 'channelId', 'clientMessageId'] as const)(
    'rejects an acknowledgement with a mismatched %s and retries with the same UUID',
    async (field) => {
      const send = vi.fn(async (command: SendChannelMessage) =>
        persistedFor(command, 'message-accepted'),
      );
      send.mockImplementationOnce(async (command) => {
        const persisted = persistedFor(command, 'message-mismatch');
        if (field === 'serverId') return { ...persisted, serverId: 'other' };
        if (field === 'channelId') return { ...persisted, channelId: 'other' };
        return { ...persisted, clientMessageId: 'another-client-id' };
      });
      const fixture = adapter(send);
      const { result } = renderHook(() =>
        useChannelMessages('server-1', 'channel-1', fixture.service),
      );
      await waitFor(() => expect(result.current.status).toBe('connected'));
      act(() => result.current.setDraft('Esperar una confirmación válida'));

      await act(() => result.current.send());
      expect(result.current.status).toBe('error');
      expect(result.current.error).toBe(
        'No pudimos completar la operación. Intentá nuevamente.',
      );
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.draft).toBe('Esperar una confirmación válida');
      expect(fixture.close).toHaveBeenCalledOnce();

      act(() => result.current.retry());
      await waitFor(() => expect(result.current.status).toBe('connected'));
      await act(() => result.current.send());

      expect(send.mock.calls[1][0].clientMessageId).toBe(
        send.mock.calls[0][0].clientMessageId,
      );
      expect(result.current.messages.map(({ id }) => id)).toEqual([
        'message-accepted',
      ]);
      expect(result.current.draft).toBe('');
    },
  );

  it('keeps the connection usable after a validation command failure', async () => {
    const send = vi.fn(async (command: SendChannelMessage) =>
      persistedFor(command, 'message-after-command-retry'),
    );
    send.mockRejectedValueOnce(
      new ChannelMessagesError('private details', 'validation'),
    );
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Corregir el comando'));

    await act(() => result.current.send());
    expect(result.current.error).toBe('El mensaje no es válido.');
    expect(result.current.status).toBe('connected');
    act(() => result.current.setDraft('Corregí el contenido'));
    await act(() => result.current.send());

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].clientMessageId).not.toBe(
      send.mock.calls[0][0].clientMessageId,
    );
    expect(send.mock.calls[1][0].content).toBe('Corregí el contenido');
    expect(result.current.status).toBe('connected');
    expect(result.current.messages).toHaveLength(1);
  });

  it('surfaces an uncorrelated channel validation error as terminal feedback', async () => {
    const fixture = adapter();
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    act(() =>
      fixture.emitError(
        new ChannelMessagesError(
          'No pudimos acceder a este canal. Intentá nuevamente.',
          'unavailable',
        ),
      ),
    );

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(
      'No pudimos completar la operación. Intentá nuevamente.',
    );
    expect(fixture.close).toHaveBeenCalledOnce();
  });

  it('keeps a saved acknowledgement visible after live delivery fails', async () => {
    const fixture = adapter();
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Ya guardado'));

    await act(() => result.current.send());
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.draft).toBe('');

    act(() =>
      fixture.emitError(
        new ChannelMessagesError('private delivery details', 'delivery_failed'),
      ),
    );
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.error).toBe(
      'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
    );
    expect(result.current.status).toBe('error');
  });

  it('preserves an uncorrelated pending send and its ID across reconnect', async () => {
    let rejectUncertainSend!: (error: ChannelMessagesError) => void;
    const uncertainSend = new Promise<ChannelMessage>((_resolve, reject) => {
      rejectUncertainSend = reject;
    });
    let sendCount = 0;
    const send = vi.fn((command: SendChannelMessage) => {
      sendCount += 1;
      if (sendCount === 2) return uncertainSend;
      return Promise.resolve(
        persistedFor(command, sendCount === 1 ? 'acknowledged' : 'retried'),
      );
    });
    let nextId = 0;
    const generateId = vi.fn(() => {
      nextId += 1;
      return `client-${nextId}`;
    });
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service, generateId),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    act(() => result.current.setDraft('Mensaje confirmado'));
    await act(() => result.current.send());
    act(() => result.current.setDraft('Mensaje sin resultado conocido'));
    let pendingAttempt!: Promise<void>;
    act(() => {
      pendingAttempt = result.current.send();
    });
    expect(result.current.sending).toBe(true);
    const uncertainClientId = send.mock.calls[1]?.[0].clientMessageId;

    act(() =>
      fixture.emitError(
        new ChannelMessagesError(
          'Se interrumpió la entrega en vivo.',
          'delivery_failed',
        ),
      ),
    );
    expect(result.current.messages.map(({ id }) => id)).toEqual([
      'acknowledged',
    ]);
    expect(result.current.draft).toBe('Mensaje sin resultado conocido');
    expect(result.current.error).toBe(
      'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
    );
    expect(result.current.status).toBe('error');

    await act(async () => {
      rejectUncertainSend(new ChannelMessagesError('', 'connection'));
      await pendingAttempt;
    });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('connected'));
    await act(() => result.current.send());

    expect(send.mock.calls[2]?.[0].clientMessageId).toBe(uncertainClientId);
    expect(send.mock.calls[2]?.[0].content).toBe(
      'Mensaje sin resultado conocido',
    );
    expect(generateId).toHaveBeenCalledTimes(2);
    expect(result.current.draft).toBe('');
  });

  it('uses a new client UUID if the draft changes after a failed send', async () => {
    const send = vi.fn(async (command: SendChannelMessage) => ({
      ...message(),
      clientMessageId: command.clientMessageId,
      content: command.content,
    }));
    send.mockRejectedValueOnce(
      new ChannelMessagesError('No llegó la confirmación.', 'unavailable'),
    );
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    act(() => result.current.setDraft('Primera versión'));
    await act(() => result.current.send());
    act(() => result.current.setDraft('Versión editada'));
    await act(() => result.current.send());

    expect(send.mock.calls[1][0].clientMessageId).not.toBe(
      send.mock.calls[0][0].clientMessageId,
    );
    expect(send.mock.calls[1][0].content).toBe('Versión editada');
  });

  it('renders a broadcast before its acknowledgement only once', async () => {
    let resolveSend!: (persisted: ChannelMessage) => void;
    const pendingSend = new Promise<ChannelMessage>((resolve) => {
      resolveSend = resolve;
    });
    const send = vi.fn((_command: SendChannelMessage) => pendingSend);
    const fixture = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Hola'));

    await act(async () => {
      const sending = result.current.send();
      const command = send.mock.calls[0][0];
      fixture.emit(persistedFor(command, 'message-1'));
      resolveSend(persistedFor(command, 'message-1'));
      await sending;
    });

    expect(result.current.messages).toHaveLength(1);
  });

  it('ignores an event for another channel', async () => {
    const fixture = adapter();
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', fixture.service),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));

    act(() => fixture.emit({ ...message(), channelId: 'channel-2' }));
    expect(result.current.messages).toHaveLength(0);
  });

  it('merges live arrivals with recent history and loads older pages before the cursor', async () => {
    const recent = deferred<{
      messages: ChannelMessage[];
      nextCursor: number;
    }>();
    const loadHistory = vi
      .fn()
      .mockReturnValueOnce(recent.promise)
      .mockResolvedValueOnce({ messages: [messageAt(1)] });
    let listener!: ChannelMessagesListener;
    const service: ChannelMessagesAdapter = {
      loadHistory,
      async connect(_context, next) {
        listener = next;
        next.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(loadHistory).toHaveBeenCalledOnce());
    act(() => listener.onMessage(messageAt(4)));
    await act(async () => {
      recent.resolve({ messages: [messageAt(2), messageAt(3)], nextCursor: 2 });
      await recent.promise;
    });
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      2, 3, 4,
    ]);
    expect(result.current.hasPrevious).toBe(true);

    await act(() => result.current.loadPrevious());
    expect(loadHistory).toHaveBeenLastCalledWith({
      serverId: 'server-1',
      channelId: 'channel-1',
      before: 2,
      signal: expect.any(AbortSignal),
    });
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(result.current.hasPrevious).toBe(false);
  });

  it('replays from the last contiguous sequence on repeated reconnects', async () => {
    const contexts: Array<{ afterSequence?: number }> = [];
    const listeners: ChannelMessagesListener[] = [];
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [messageAt(1)] }),
      async connect(context, listener) {
        contexts.push(context);
        listeners.push(listener);
        if (contexts.length === 2) {
          listener.onMessage(messageAt(3));
          listener.onMessage(messageAt(2));
          listener.onMessage(messageAt(3));
        }
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(contexts).toHaveLength(2));
    expect(contexts[1].afterSequence).toBe(1);
    await waitFor(() =>
      expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
        1, 2, 3,
      ]),
    );

    act(() => listeners[1].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(contexts).toHaveLength(3));
    expect(contexts[2].afterSequence).toBe(3);
  });

  it('does not treat a gap in the first history page as viewed progress', async () => {
    const service: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [messageAt(1), messageAt(3)] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.contiguousSequence).toBe(1);
  });

  it('does not use a live event as the reconnect cursor if initial history failed', async () => {
    const contexts: Array<{ afterSequence?: number }> = [];
    const listeners: ChannelMessagesListener[] = [];
    const loadHistory = vi
      .fn()
      .mockRejectedValueOnce(new Error('private detail'))
      .mockResolvedValueOnce({ messages: [messageAt(1), messageAt(2)] });
    const service: ChannelMessagesAdapter = {
      loadHistory,
      async connect(context, listener) {
        contexts.push(context);
        listeners.push(listener);
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.historyError).toBeTruthy());
    act(() => listeners[0].onMessage(messageAt(2)));
    act(() => listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(contexts).toHaveLength(2));
    expect(contexts[1].afterSequence).toBeUndefined();
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      1, 2,
    ]);
  });

  it('retries a failed history read without reopening a healthy socket', async () => {
    const loadHistory = vi
      .fn()
      .mockRejectedValueOnce(new Error('private detail'))
      .mockResolvedValueOnce({ messages: [messageAt(1)] });
    const connect = vi.fn(
      async (_context, listener: ChannelMessagesListener) => {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    );
    const service: ChannelMessagesAdapter = { loadHistory, connect };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.historyError).toBeTruthy());
    expect(result.current.historyReady).toBe(false);
    act(() => result.current.retryHistory());
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      1,
    ]);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('ignores an older page returned after changing channels', async () => {
    const older = deferred<{ messages: ChannelMessage[] }>();
    const service: ChannelMessagesAdapter = {
      loadHistory: vi.fn(async ({ channelId, before }) => {
        if (before !== undefined) return older.promise;
        return channelId === 'channel-1'
          ? { messages: [messageAt(2)], nextCursor: 2 }
          : { messages: [messageAt(1, 'channel-2')] };
      }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result, rerender } = renderHook(
      ({ channelId }) => useChannelMessages('server-1', channelId, service),
      { initialProps: { channelId: 'channel-1' } },
    );
    await waitFor(() => expect(result.current.hasPrevious).toBe(true));
    let loading!: Promise<void>;
    act(() => {
      loading = result.current.loadPrevious();
    });
    rerender({ channelId: 'channel-2' });
    await act(async () => {
      older.resolve({ messages: [messageAt(1)] });
      await loading;
    });
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    expect(result.current.messages.map(({ channelId }) => channelId)).toEqual([
      'channel-2',
    ]);
  });

  it('allows another older-page attempt after disconnecting mid-request', async () => {
    const older = deferred<{ messages: ChannelMessage[] }>();
    const listeners: ChannelMessagesListener[] = [];
    const loadHistory = vi
      .fn()
      .mockResolvedValueOnce({
        messages: [messageAt(2)],
        nextCursor: 2,
      })
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ messages: [messageAt(2)], nextCursor: 2 })
      .mockResolvedValueOnce({
        messages: [messageAt(1)],
      });
    const service: ChannelMessagesAdapter = {
      loadHistory,
      async connect(_context, listener) {
        listeners.push(listener);
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', service),
    );
    await waitFor(() => expect(result.current.hasPrevious).toBe(true));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.loadPrevious();
    });
    act(() => listeners[0].onStatus('closed'));
    act(() => result.current.retry());
    await waitFor(() => expect(listeners).toHaveLength(2));
    await waitFor(() => expect(result.current.loadingHistory).toBe(false));
    await act(async () => {
      older.resolve({ messages: [messageAt(1)] });
      await pending;
    });
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      2,
    ]);
    await act(() => result.current.loadPrevious());
    expect(result.current.messages.map(({ sequence }) => sequence)).toEqual([
      1, 2,
    ]);
  });
});

it.each(['forbidden_word', 'message_filter_unavailable'] as const)(
  'retains send draft on %s and permits a corrected send without reconnect',
  async (code) => {
    const send = vi.fn(async (command: SendChannelMessage) =>
      persistedFor(command, 'corrected'),
    );
    send.mockRejectedValueOnce(
      new ChannelMessagesError('private detail', code),
    );
    const h = adapter(send);
    const { result } = renderHook(() =>
      useChannelMessages('server-1', 'channel-1', h.service),
    );
    await waitFor(() => expect(result.current.historyReady).toBe(true));
    act(() => result.current.setDraft('Rejected text'));
    await act(() => result.current.send());
    expect(result.current.draft).toBe('Rejected text');
    expect(result.current.messages).toEqual([]);
    expect(result.current.status).toBe('connected');
    expect(result.current.error).not.toContain('private detail');
    expect(result.current.error).toContain(
      code === 'forbidden_word' ? 'palabra prohibida' : 'verificar el filtro',
    );
    act(() => result.current.setDraft('Corrected text'));
    await act(() => result.current.send());
    expect(result.current.draft).toBe('');
    expect(result.current.messages).toHaveLength(1);
    expect(send.mock.calls[1][0].clientMessageId).not.toBe(
      send.mock.calls[0][0].clientMessageId,
    );
    expect(h.connect).toHaveBeenCalledOnce();
  },
);
