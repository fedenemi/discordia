import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { createWebChannelMessagesAdapter } from './webChannelMessagesAdapter';
import { ChannelConversation } from '../features/messages/ChannelConversation';

const context = { serverId: 'server-1', channelId: 'channel-1' };
class BrowserSocket {
  static OPEN = 1;
  static instances: BrowserSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  close = vi.fn(() => {
    this.readyState = 3;
  });
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    BrowserSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
}
function session(accessToken = 'memory-token') {
  setActiveSession({
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: { userId: 'author-1', sessionId: 'session-1', isStaff: false },
  });
}
const listener = () => ({
  onStatus: vi.fn(),
  onMessage: vi.fn(),
  onError: vi.fn(),
});
let webChannelMessagesAdapter: ReturnType<
  typeof createWebChannelMessagesAdapter
>;
let fetchHistory: ReturnType<typeof vi.fn>;
beforeEach(() => {
  session();
  BrowserSocket.instances = [];
  vi.stubGlobal('WebSocket', BrowserSocket);
  fetchHistory = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ items: [], has_more: false, next_cursor: null }),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', fetchHistory);
  webChannelMessagesAdapter = createWebChannelMessagesAdapter(
    'https://gateway.example.test',
  );
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.unstubAllGlobals();
});
function show(channelId = context.channelId) {
  return render(
    <ChannelConversation
      serverId={context.serverId}
      channelId={channelId}
      serverName="Comunidad"
      channelName="general"
      adapter={webChannelMessagesAdapter}
      reconnectDelaysMs={[]}
      back={vi.fn()}
    />,
  );
}

describe('browser Gateway messaging', () => {
  it('offers the fixed protocol and current access token without credentials in the URL', async () => {
    const abort = new AbortController();
    const opening = webChannelMessagesAdapter.connect(
      { ...context, signal: abort.signal },
      listener(),
    );
    const rejection = expect(opening).rejects.toMatchObject({
      code: 'connection',
    });
    const socket = BrowserSocket.instances[0];
    expect(socket.url).toBe('wss://gateway.example.test/ws');
    expect(socket.protocols).toEqual([
      'discordia.auth.v1',
      'discordia.jwt.memory-token',
    ]);
    abort.abort();
    await rejection;
    session('renewed-token');
    const secondAbort = new AbortController();
    const second = webChannelMessagesAdapter.connect(
      { ...context, signal: secondAbort.signal },
      listener(),
    );
    const secondRejection = expect(second).rejects.toMatchObject({
      code: 'connection',
    });
    expect(BrowserSocket.instances[1].protocols[1]).toBe(
      'discordia.jwt.renewed-token',
    );
    secondAbort.abort();
    await secondRejection;
  });

  it('does not open a socket without a session or after cancellation', async () => {
    clearActiveSession();
    await expect(
      webChannelMessagesAdapter.connect(context, listener()),
    ).rejects.toMatchObject({ code: 'connection' });
    session();
    const abort = new AbortController();
    abort.abort();
    await expect(
      webChannelMessagesAdapter.connect(
        { ...context, signal: abort.signal },
        listener(),
      ),
    ).rejects.toMatchObject({ code: 'connection' });
    expect(BrowserSocket.instances).toHaveLength(0);
  });

  it('waits for subscribed, reads real history, and renders ack plus broadcast once', async () => {
    show();
    const socket = BrowserSocket.instances[0];
    act(() => socket.emit({ type: 'connected' }));
    expect(fetchHistory).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Conectando');
    await act(async () =>
      socket.emit({ type: 'subscribed', channel_id: context.channelId }),
    );
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledOnce());
    expect(fetchHistory).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/messages/channels/channel-1',
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer memory-token',
        },
      }),
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
      {
        target: { value: 'Hola real' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    const command = JSON.parse(socket.sent[1]);
    const message = {
      id: 'message-1',
      server_id: context.serverId,
      channel_id: context.channelId,
      author_id: 'author-1',
      client_message_id: command.client_message_id,
      sequence: 1,
      content: command.content,
      created_at: '2026-09-28T00:00:00Z',
    };
    await act(async () => {
      socket.emit({
        type: 'message_ack',
        client_message_id: command.client_message_id,
        message,
      });
      socket.emit({
        type: 'message_created',
        channel_id: context.channelId,
        message,
      });
    });
    expect(screen.getAllByText('Hola real')).toHaveLength(1);
    expect(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
    ).toHaveValue('');
  });

  it('preserves a draft on lost delivery and reconnects from the contiguous cursor', async () => {
    show();
    const socket = BrowserSocket.instances[0];
    await act(async () => {
      socket.emit({ type: 'connected' });
      socket.emit({ type: 'subscribed', channel_id: context.channelId });
    });
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledOnce());
    act(() =>
      socket.emit({
        type: 'message_created',
        channel_id: context.channelId,
        message: {
          id: 'm1',
          server_id: context.serverId,
          channel_id: context.channelId,
          author_id: 'other',
          client_message_id: 'c1',
          sequence: 1,
          content: 'Otro cliente',
          created_at: '2026-09-28T00:00:00Z',
        },
      }),
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
      {
        target: { value: 'Borrador incierto' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    const command = JSON.parse(socket.sent[1]);
    await act(async () => socket.onclose?.());
    expect(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
    ).toHaveValue('Borrador incierto');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    const next = BrowserSocket.instances[1];
    await act(async () => {
      next.emit({ type: 'connected' });
      next.emit({ type: 'subscribed', channel_id: context.channelId });
    });
    expect(JSON.parse(next.sent[0])).toEqual({
      type: 'subscribe',
      channel_id: context.channelId,
      after: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(JSON.parse(next.sent[1]).client_message_id).toBe(
      command.client_message_id,
    );
  });

  it('closes a pending socket on channel change and ignores its late events', async () => {
    const view = show();
    const previous = BrowserSocket.instances[0];
    view.rerender(
      <ChannelConversation
        serverId={context.serverId}
        channelId="channel-2"
        serverName="Comunidad"
        channelName="otro"
        adapter={webChannelMessagesAdapter}
        reconnectDelaysMs={[]}
        back={vi.fn()}
      />,
    );
    expect(previous.close).toHaveBeenCalledOnce();
    act(() => {
      previous.emit({ type: 'connected' });
      previous.emit({ type: 'subscribed', channel_id: context.channelId });
    });
    expect(previous.sent).toHaveLength(0);
    expect(fetchHistory).not.toHaveBeenCalled();
    const next = BrowserSocket.instances[1];
    view.unmount();
    expect(next.close).toHaveBeenCalledOnce();
  });
});
