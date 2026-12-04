import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type SendChannelMessage,
} from '../index';

import { createGatewayChannelMessagesAdapter } from './gatewayChannelMessagesAdapter';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_MESSAGE_ID = '44444444-4444-4444-8444-444444444444';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly sent: string[] = [];
  readonly headers: Record<string, string>;
  readyState = FakeWebSocket.CONNECTING;
  closeCalls = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols: string | string[] | null | undefined,
    options: { headers: Record<string, string> },
  ) {
    this.headers = options.headers;
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error('socket is not open');
    }
    this.sent.push(data);
  }

  close() {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
}

const openSocket = vi.fn(
  (url: string, accessToken: string) =>
    new FakeWebSocket(url, [], {
      headers: { Authorization: `Bearer ${accessToken}` },
    }) as unknown as WebSocket,
);
const gatewayChannelMessagesAdapter = createGatewayChannelMessagesAdapter(
  'https://gateway.example.test/api/v1',
  openSocket,
);

const sendCommand: SendChannelMessage = {
  serverId: SERVER_ID,
  channelId: CHANNEL_ID,
  clientMessageId: CLIENT_MESSAGE_ID,
  content: 'Hola desde Mobile',
};

function wireMessage() {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    server_id: SERVER_ID,
    channel_id: CHANNEL_ID,
    author_id: USER_ID,
    client_message_id: CLIENT_MESSAGE_ID,
    sequence: 1,
    content: sendCommand.content,
    created_at: '2026-09-25T00:00:00Z',
  };
}

function listener() {
  return {
    onStatus: vi.fn(),
    onMessage: vi.fn(),
    onError: vi.fn(),
  };
}

function authenticate() {
  setActiveSession({
    accessToken: 'current-memory-token',
    refreshToken: 'refresh-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:15:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: {
      userId: USER_ID,
      sessionId: '66666666-6666-4666-8666-666666666666',
      isStaff: false,
    },
  });
}

async function connect(nextListener = listener()) {
  const opening = gatewayChannelMessagesAdapter.connect(
    { serverId: SERVER_ID, channelId: CHANNEL_ID },
    nextListener,
  );
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error('WebSocket was not created');
  socket.open();
  socket.emit({ type: 'connected' });
  socket.emit({ type: 'subscribed', channel_id: CHANNEL_ID });
  return { connection: await opening, listener: nextListener, socket };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  authenticate();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('gatewayChannelMessagesAdapter', () => {
  it('reads history through the transport the platform injects', async () => {
    const transport = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ items: [], has_more: false, next_cursor: null }),
        ),
    );
    const adapter = createGatewayChannelMessagesAdapter(
      'https://gateway.example.test',
      openSocket,
      transport,
    );

    await expect(
      adapter.loadHistory({ serverId: SERVER_ID, channelId: CHANNEL_ID }),
    ).resolves.toEqual({ messages: [] });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(
      new Headers(transport.mock.calls[0]![1]?.headers).get('Authorization'),
    ).toBe('Bearer current-memory-token');
  });

  it('opens the current session socket and subscribes after socket readiness', async () => {
    const nextListener = listener();
    const opening = gatewayChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID },
      nextListener,
    );
    const socket = FakeWebSocket.instances[0];
    if (!socket) throw new Error('WebSocket was not created');

    expect(socket.url).toBe('wss://gateway.example.test/ws');
    expect(openSocket).toHaveBeenCalledWith(
      'wss://gateway.example.test/ws',
      'current-memory-token',
    );
    expect(socket.sent).toEqual([]);

    socket.open();
    socket.emit({ type: 'connected' });
    expect(nextListener.onStatus).toHaveBeenLastCalledWith('connecting');
    socket.emit({ type: 'subscribed', channel_id: CHANNEL_ID });
    const connection = await opening;

    expect(socket.sent).toEqual([
      JSON.stringify({ type: 'subscribe', channel_id: CHANNEL_ID }),
    ]);
    expect(nextListener.onStatus).toHaveBeenLastCalledWith('connected');
    connection.close();
  });

  it('passes the contiguous recovery cursor in the subscribe command', async () => {
    const opening = gatewayChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID, afterSequence: 11 },
      listener(),
    );
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.emit({ type: 'connected' });
    socket.emit({ type: 'subscribed', channel_id: CHANNEL_ID });
    const connection = await opening;

    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'subscribe',
      channel_id: CHANNEL_ID,
      after: 11,
    });
    connection.close();
  });

  it('parses acknowledgements and broadcasts into the shared message contract', async () => {
    const connected = await connect();
    const sending = connected.connection.send(sendCommand);
    expect(JSON.parse(connected.socket.sent[1] ?? '{}')).toEqual({
      type: 'send_message',
      server_id: SERVER_ID,
      channel_id: CHANNEL_ID,
      client_message_id: CLIENT_MESSAGE_ID,
      content: sendCommand.content,
    });

    connected.socket.emit({
      type: 'message_ack',
      client_message_id: CLIENT_MESSAGE_ID,
      message: wireMessage(),
    });
    await expect(sending).resolves.toMatchObject({
      clientMessageId: CLIENT_MESSAGE_ID,
      serverId: SERVER_ID,
      channelId: CHANNEL_ID,
      authorId: USER_ID,
      own: true,
      sequence: 1,
    });
    connected.socket.emit({
      type: 'message_created',
      channel_id: CHANNEL_ID,
      message: wireMessage(),
    });
    expect(connected.listener.onMessage).toHaveBeenCalledTimes(2);
    connected.connection.close();
  });

  it('turns forbidden and validation envelopes into safe typed errors', async () => {
    const forbidden = await connect();
    const forbiddenSend = forbidden.connection.send(sendCommand);
    forbidden.socket.emit({
      type: 'error',
      code: 'forbidden',
      message: 'private authorization details',
    });
    await expect(forbiddenSend).rejects.toMatchObject({
      code: 'forbidden',
      message: 'No tenés permiso para enviar mensajes en este canal.',
    });
    expect(forbidden.listener.onError).not.toHaveBeenCalled();
    forbidden.connection.close();

    const invalid = await connect();
    const invalidSend = invalid.connection.send(sendCommand);
    invalid.socket.emit({
      type: 'error',
      code: 'validation_error',
      message: 'private validator details',
    });
    await expect(invalidSend).rejects.toMatchObject({ code: 'validation' });
    expect(JSON.stringify(invalid.listener.onError.mock.calls)).not.toContain(
      'private validator details',
    );
    invalid.connection.close();
  });

  it('keeps the socket usable after a rejected message format', async () => {
    const connected = await connect();
    const rejectedSend = connected.connection.send(sendCommand);
    connected.socket.emit({
      type: 'error',
      code: 'validation_error',
      message: 'private validator details',
    });
    await expect(rejectedSend).rejects.toMatchObject({ code: 'validation' });

    expect(connected.listener.onError).not.toHaveBeenCalled();
    expect(connected.socket.closeCalls).toBe(0);

    const corrected = {
      ...sendCommand,
      clientMessageId: '77777777-7777-4777-8777-777777777777',
      content: 'Mensaje corregido',
    };
    const acceptedSend = connected.connection.send(corrected);
    connected.socket.emit({
      type: 'message_ack',
      client_message_id: corrected.clientMessageId,
      message: {
        ...wireMessage(),
        client_message_id: corrected.clientMessageId,
        content: corrected.content,
      },
    });
    await expect(acceptedSend).resolves.toMatchObject({
      clientMessageId: corrected.clientMessageId,
      content: corrected.content,
    });
    connected.connection.close();
  });

  it('keeps an acknowledged message visible after an uncorrelated delivery failure', async () => {
    const connected = await connect();
    const sending = connected.connection.send(sendCommand);
    connected.socket.emit({
      type: 'message_ack',
      client_message_id: CLIENT_MESSAGE_ID,
      message: wireMessage(),
    });
    await expect(sending).resolves.toMatchObject({
      clientMessageId: CLIENT_MESSAGE_ID,
    });

    connected.socket.emit({
      type: 'error',
      code: 'delivery_unavailable',
      message: 'Message was saved but live delivery is temporarily unavailable',
    });
    expect(connected.listener.onMessage).toHaveBeenCalledOnce();
    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'delivery_failed',
        message:
          'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
      }),
    );
    expect(connected.socket.closeCalls).toBe(1);
    expect(JSON.stringify(connected.listener.onError.mock.calls)).not.toContain(
      'Message was saved but live delivery is temporarily unavailable',
    );
    connected.connection.close();
  });

  it('keeps a later pending send uncertain when delivery failure has no message ID', async () => {
    const connected = await connect();
    const firstSend = connected.connection.send(sendCommand);
    connected.socket.emit({
      type: 'message_ack',
      client_message_id: CLIENT_MESSAGE_ID,
      message: wireMessage(),
    });
    await expect(firstSend).resolves.toMatchObject({
      clientMessageId: CLIENT_MESSAGE_ID,
    });

    const nextCommand = {
      ...sendCommand,
      clientMessageId: '77777777-7777-4777-8777-777777777777',
      content: 'Segundo mensaje pendiente',
    };
    const nextSend = connected.connection.send(nextCommand);
    connected.socket.emit({
      type: 'error',
      code: 'delivery_unavailable',
      message: 'private live delivery details',
    });

    await expect(nextSend).rejects.toMatchObject({ code: 'connection' });
    expect(connected.listener.onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: CLIENT_MESSAGE_ID }),
    );
    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'delivery_failed',
        message:
          'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
      }),
    );
    expect(connected.listener.onMessage).toHaveBeenCalledTimes(1);
    expect(connected.socket.closeCalls).toBe(1);
    expect(JSON.stringify(connected.listener.onError.mock.calls)).not.toContain(
      'private live delivery details',
    );
    connected.connection.close();
  });

  it('does not lose live delivery feedback when a broadcast follows an acknowledgement', async () => {
    const connected = await connect();
    const sending = connected.connection.send(sendCommand);
    connected.socket.emit({
      type: 'message_ack',
      client_message_id: CLIENT_MESSAGE_ID,
      message: wireMessage(),
    });
    await expect(sending).resolves.toMatchObject({
      clientMessageId: CLIENT_MESSAGE_ID,
    });
    connected.socket.emit({
      type: 'message_created',
      channel_id: CHANNEL_ID,
      message: {
        ...wireMessage(),
        id: '88888888-8888-4888-8888-888888888888',
        client_message_id: '99999999-9999-4999-8999-999999999999',
        sequence: 2,
      },
    });
    connected.socket.emit({ type: 'error', code: 'delivery_unavailable' });

    expect(connected.listener.onMessage).toHaveBeenCalledTimes(2);
    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'delivery_failed' }),
    );
    connected.connection.close();
  });

  it('reports live delivery failure without implying a message was acknowledged', async () => {
    const connected = await connect();
    connected.socket.emit({ type: 'error', code: 'delivery_unavailable' });

    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'delivery_failed',
        message:
          'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
      }),
    );
    expect(connected.listener.onMessage).not.toHaveBeenCalled();
    expect(connected.socket.closeCalls).toBe(1);
    connected.connection.close();
  });

  it('reports a validation error when no send is pending', async () => {
    const connected = await connect();
    connected.socket.emit({
      type: 'error',
      code: 'invalid_format',
      message: 'private subscription validator details',
    });

    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'unavailable',
        message: 'No pudimos acceder a este canal. Intentá nuevamente.',
      }),
    );
    expect(JSON.stringify(connected.listener.onError.mock.calls)).not.toContain(
      'private subscription validator details',
    );
    connected.connection.close();
  });

  it('rejects connection readiness after the bounded handshake timeout', async () => {
    vi.useFakeTimers();
    const nextListener = listener();
    const opening = gatewayChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID },
      nextListener,
    );
    const socket = FakeWebSocket.instances[0];
    if (!socket) throw new Error('WebSocket was not created');

    const rejected = expect(opening).rejects.toMatchObject({
      code: 'connection',
    });
    await vi.advanceTimersByTimeAsync(10_001);
    await rejected;
    expect(socket.closeCalls).toBe(1);
    expect(nextListener.onStatus).toHaveBeenLastCalledWith('error');
  });

  it('waits for channel admission and rejects a denied subscription', async () => {
    const nextListener = listener();
    const opening = gatewayChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID },
      nextListener,
    );
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.emit({ type: 'connected' });
    expect(nextListener.onStatus).toHaveBeenLastCalledWith('connecting');
    expect(socket.sent).toHaveLength(1);

    const rejected = expect(opening).rejects.toMatchObject({
      code: 'forbidden',
    });
    socket.emit({
      type: 'error',
      code: 'forbidden',
      message: 'private details',
    });
    await rejected;
    expect(socket.closeCalls).toBe(1);
    expect(nextListener.onStatus).toHaveBeenLastCalledWith('error');
  });

  it('rejects a subscription acknowledgement for another channel', async () => {
    const opening = gatewayChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID },
      listener(),
    );
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.emit({ type: 'connected' });
    const rejected = expect(opening).rejects.toMatchObject({
      code: 'unavailable',
    });
    socket.emit({ type: 'subscribed', channel_id: SERVER_ID });
    await rejected;
    expect(socket.closeCalls).toBe(1);
  });

  it('closes a socket still connecting when its channel owner unmounts', async () => {
    const controller = new AbortController();
    const opening = gatewayChannelMessagesAdapter.connect(
      {
        serverId: SERVER_ID,
        channelId: CHANNEL_ID,
        signal: controller.signal,
      },
      listener(),
    );
    const socket = FakeWebSocket.instances[0];
    if (!socket) throw new Error('WebSocket was not created');
    const rejected = expect(opening).rejects.toMatchObject({
      code: 'connection',
    });

    controller.abort();
    await rejected;

    expect(socket.closeCalls).toBe(1);
  });

  it('rejects a send after the bounded acknowledgement timeout', async () => {
    vi.useFakeTimers();
    const connected = await connect();
    const sending = connected.connection.send(sendCommand);

    const rejected = expect(sending).rejects.toMatchObject({
      code: 'unavailable',
    });
    await vi.advanceTimersByTimeAsync(10_001);
    await rejected;
    expect(connected.listener.onMessage).not.toHaveBeenCalled();
    connected.connection.close();
  });

  it('closes the native socket and ignores events after teardown', async () => {
    const connected = await connect();
    connected.connection.close();
    connected.socket.emit({
      type: 'message_created',
      channel_id: CHANNEL_ID,
      message: wireMessage(),
    });

    expect(connected.socket.closeCalls).toBe(1);
    expect(connected.listener.onStatus).toHaveBeenLastCalledWith('closed');
    expect(connected.listener.onMessage).not.toHaveBeenCalled();
  });

  it('reports channel subscription denial without changing socket readiness', async () => {
    const connected = await connect();
    connected.socket.emit({
      type: 'error',
      code: 'forbidden',
      message: 'Access denied to channel',
    });

    expect(connected.listener.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'forbidden',
        message: 'No tenés permiso para acceder a este canal.',
      }),
    );
    expect(connected.listener.onStatus).toHaveBeenLastCalledWith('connected');
    connected.connection.close();
  });
});

describe('Gateway message editing', () => {
  const editedWire = () => ({
    ...wireMessage(),
    content: 'Corrected',
    revision: 1,
    edited_at: '2026-09-25T01:00:00Z',
    deleted_at: null,
  });
  const command = {
    channelId: CHANNEL_ID,
    messageId: wireMessage().id,
    content: 'Corrected',
  };

  it('sends only the approved edit fields and resolves the matching persisted ACK', async () => {
    const live = await connect();
    const editing = live.connection.edit!(command);
    expect(JSON.parse(live.socket.sent.at(-1)!)).toEqual({
      type: 'edit_message',
      channel_id: CHANNEL_ID,
      message_id: command.messageId,
      content: command.content,
    });
    await expect(live.connection.send(sendCommand)).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(live.connection.edit!(command)).rejects.toMatchObject({
      code: 'unavailable',
    });
    live.socket.emit({
      type: 'message_updated',
      channel_id: CHANNEL_ID,
      message: editedWire(),
    });
    live.socket.emit({ type: 'message_edit_ack', message: editedWire() });
    await expect(editing).resolves.toMatchObject({
      id: command.messageId,
      revision: 1,
      content: 'Corrected',
    });
    expect(live.listener.onMessage).toHaveBeenCalledTimes(2);
    live.connection.close();
  });
  it.each(['not_found', 'edit_unavailable', 'invalid_format'])(
    'rejects %s without destroying the subscribed connection',
    async (code) => {
      const live = await connect();
      const editing = live.connection.edit!(command);
      const rejected = expect(editing).rejects.toMatchObject({
        code:
          code === 'not_found'
            ? 'not_found'
            : code === 'invalid_format'
              ? 'validation'
              : 'unavailable',
      });
      live.socket.emit({ type: 'error', code, message: 'private detail' });
      await rejected;
      expect(live.listener.onError).not.toHaveBeenCalled();
      expect(live.socket.closeCalls).toBe(0);
      live.connection.close();
    },
  );
  it('closes on an edit timeout so a late ACK cannot confirm a retry', async () => {
    vi.useFakeTimers();
    const live = await connect();
    const editing = live.connection.edit!(command);
    const rejected = expect(editing).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(live.socket.closeCalls).toBe(1);
    live.socket.emit({ type: 'message_edit_ack', message: editedWire() });
    expect(live.listener.onMessage).not.toHaveBeenCalled();
  });
  it('keeps an acknowledged edit when live publication subsequently fails', async () => {
    const live = await connect();
    const editing = live.connection.edit!(command);
    live.socket.emit({ type: 'message_edit_ack', message: editedWire() });
    await expect(editing).resolves.toMatchObject({
      content: 'Corrected',
      revision: 1,
    });
    live.socket.emit({ type: 'error', code: 'delivery_unavailable' });
    expect(live.listener.onMessage).toHaveBeenCalledOnce();
    expect(live.socket.closeCalls).toBe(1);
  });
  it('recognizes deletion replay and rejects malformed update events', async () => {
    const live = await connect();
    live.socket.emit({
      type: 'message_updated',
      channel_id: CHANNEL_ID,
      message: wireMessage(),
    });
    expect(live.listener.onError).toHaveBeenCalledOnce();
    live.socket.emit({
      type: 'message_deleted',
      channel_id: CHANNEL_ID,
      message: {
        ...wireMessage(),
        content: null,
        revision: 1,
        deleted_at: '2026-09-25T01:00:00Z',
      },
    });
    expect(live.listener.onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: null, sequence: 1, revision: 1 }),
    );
    live.connection.close();
  });
});

describe('Gateway message deletion', () => {
  const command = { channelId: CHANNEL_ID, messageId: wireMessage().id };
  const deletedWire = () => ({
    ...wireMessage(),
    author_id: 'other-author',
    content: null,
    revision: 1,
    deleted_at: '2026-10-07T01:00:00Z',
  });
  it('sends the existing command, accepts a foreign tombstone and serializes all operations', async () => {
    const live = await connect();
    const deleting = live.connection.delete!(command);
    expect(JSON.parse(live.socket.sent.at(-1)!)).toEqual({
      type: 'delete_message',
      channel_id: CHANNEL_ID,
      message_id: command.messageId,
    });
    await expect(live.connection.send(sendCommand)).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(
      live.connection.edit!({ ...command, content: 'Edit' }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    await expect(live.connection.delete!(command)).rejects.toMatchObject({
      code: 'unavailable',
    });
    live.socket.emit({ type: 'message_delete_ack', message: deletedWire() });
    await expect(deleting).resolves.toMatchObject({
      own: false,
      content: null,
      revision: 1,
    });
    live.socket.emit({ type: 'error', code: 'delivery_unavailable' });
    expect(live.listener.onMessage).toHaveBeenCalledOnce();
    expect(live.socket.closeCalls).toBe(1);
  });
  it('settles from a matching authoritative event even if the ACK is lost', async () => {
    const live = await connect();
    const deleting = live.connection.delete!(command);
    live.socket.emit({
      type: 'message_deleted',
      channel_id: CHANNEL_ID,
      message: deletedWire(),
    });
    await expect(deleting).resolves.toMatchObject({ content: null });
    live.connection.close();
  });
  it.each(['not_found', 'delete_unavailable', 'invalid_format'])(
    'allows explicit correction/retry after %s',
    async (code) => {
      const live = await connect();
      const deleting = live.connection.delete!(command);
      const rejected = expect(deleting).rejects.toMatchObject({
        code:
          code === 'not_found'
            ? 'not_found'
            : code === 'invalid_format'
              ? 'validation'
              : 'unavailable',
      });
      live.socket.emit({ type: 'error', code, message: 'private detail' });
      await rejected;
      expect(live.listener.onError).not.toHaveBeenCalled();
      expect(live.socket.closeCalls).toBe(0);
      live.connection.close();
    },
  );
  it('closes on lost ACK timeout and ignores late frames', async () => {
    vi.useFakeTimers();
    const live = await connect();
    const deleting = live.connection.delete!(command);
    const rejected = expect(deleting).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    live.socket.emit({ type: 'message_delete_ack', message: deletedWire() });
    expect(live.socket.closeCalls).toBe(1);
    expect(live.listener.onMessage).not.toHaveBeenCalled();
  });
  it.each([
    wireMessage(),
    { ...deletedWire(), channel_id: 'wrong-channel' },
    { ...deletedWire(), content: 'leaked text' },
  ])('rejects invalid or cross-channel tombstones', async (message) => {
    const live = await connect();
    const deleting = live.connection.delete!(command);
    const rejected = expect(deleting).rejects.toMatchObject({
      code: 'uncertain',
    });
    live.socket.emit({ type: 'message_delete_ack', message });
    await rejected;
    expect(live.listener.onMessage).not.toHaveBeenCalled();
    expect(live.socket.closeCalls).toBe(1);
  });
  it('does not correlate a valid tombstone for another target', async () => {
    vi.useFakeTimers();
    const live = await connect();
    const deleting = live.connection.delete!(command);
    const rejected = expect(deleting).rejects.toMatchObject({
      code: 'uncertain',
    });
    live.socket.emit({
      type: 'message_delete_ack',
      message: { ...deletedWire(), id: 'another-target', sequence: 2 },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(live.listener.onMessage).toHaveBeenCalledOnce();
  });
});

it.each([
  'forbidden_word',
  'message_filter_unavailable',
  'mentions_unavailable',
] as const)(
  'correlates %s sends, ignores unrelated envelopes and keeps the admitted socket',
  async (code) => {
    const live = await connect();
    const pending = live.connection.send(sendCommand);
    const rejection = expect(pending).rejects.toMatchObject({ code });
    for (const envelope of [
      { channel_id: CHANNEL_ID, client_message_id: 'other' },
      { channel_id: SERVER_ID, client_message_id: CLIENT_MESSAGE_ID },
      { client_message_id: CLIENT_MESSAGE_ID },
      { channel_id: CHANNEL_ID, message_id: CLIENT_MESSAGE_ID },
      {
        channel_id: CHANNEL_ID,
        client_message_id: CLIENT_MESSAGE_ID,
        request_id: 'reaction',
      },
    ])
      live.socket.emit({ type: 'error', code, ...envelope });
    expect(live.listener.onError).not.toHaveBeenCalled();
    live.socket.emit({
      type: 'error',
      code,
      channel_id: CHANNEL_ID,
      client_message_id: CLIENT_MESSAGE_ID,
      message: 'private detail',
    });
    await rejection;
    expect(live.socket.closeCalls).toBe(0);
    expect(live.listener.onError).not.toHaveBeenCalled();
    const corrected = live.connection.send({
      ...sendCommand,
      content: 'Corrected',
    });
    live.socket.emit({
      type: 'message_ack',
      client_message_id: CLIENT_MESSAGE_ID,
      message: { ...wireMessage(), content: 'Corrected' },
    });
    await expect(corrected).resolves.toMatchObject({ content: 'Corrected' });
    live.connection.close();
  },
);
it.each(['forbidden_word', 'message_filter_unavailable'] as const)(
  'correlates %s edits without mutating the visible message or closing the socket',
  async (code) => {
    const live = await connect();
    const command = {
      channelId: CHANNEL_ID,
      messageId: wireMessage().id,
      content: 'Draft',
    };
    const pending = live.connection.edit!(command);
    const rejection = expect(pending).rejects.toMatchObject({ code });
    live.socket.emit({
      type: 'error',
      code,
      channel_id: CHANNEL_ID,
      client_message_id: command.messageId,
    });
    live.socket.emit({
      type: 'error',
      code,
      channel_id: CHANNEL_ID,
      message_id: command.messageId,
    });
    await rejection;
    expect(live.socket.closeCalls).toBe(0);
    expect(live.listener.onMessage).not.toHaveBeenCalled();
    expect(live.listener.onError).not.toHaveBeenCalled();
    // A late refusal with no pending command does not revoke channel admission.
    live.socket.emit({
      type: 'error',
      code,
      channel_id: CHANNEL_ID,
      message_id: command.messageId,
    });
    expect(live.listener.onError).not.toHaveBeenCalled();
    live.connection.close();
  },
);
