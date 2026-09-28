import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';

import { mobileChannelMessagesAdapter } from './mobileChannelMessagesAdapter';

const SERVER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test/api/v1' }),
}));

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
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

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
    this.onclose?.({} as WebSocketCloseEvent);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as WebSocketMessageEvent);
  }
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

describe('mobileChannelMessagesAdapter', () => {
  it('uses the native bearer handshake and subscribes after socket readiness', async () => {
    const nextListener = listener();
    const opening = mobileChannelMessagesAdapter.connect(
      { serverId: SERVER_ID, channelId: CHANNEL_ID },
      nextListener,
    );
    const socket = FakeWebSocket.instances[0];
    if (!socket) throw new Error('WebSocket was not created');

    expect(socket.url).toBe('wss://gateway.example.test/ws');
    expect(socket.protocols).toEqual([]);
    expect(socket.headers).toEqual({
      Authorization: 'Bearer current-memory-token',
    });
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
});
