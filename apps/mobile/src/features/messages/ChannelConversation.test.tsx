import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';
import {
  type ChannelMessage,
  ChannelMessagesError,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from '@discordia/shared';

import { ChannelConversation } from './ChannelConversation';

const { nativeClientMessageId } = vi.hoisted(() => ({
  nativeClientMessageId: '77777777-7777-4777-8777-777777777777',
}));

vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => nativeClientMessageId),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ActivityIndicator: host('ActivityIndicator'),
    AppState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function press(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(node => node.props.accessibilityLabel === label || text(node, label));
  const onPress: unknown = target?.props.onPress;
  if (typeof onPress !== 'function') throw new Error(`Button not found: ${label}`);
  onPress();
}

function input(root: TestInstance) {
  const target = root.queryAll(node => node.type === 'TextInput')[0];
  if (!target) throw new Error('Message composer was not rendered');
  return target;
}

async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Mobile channel conversation', () => {
  it('keeps the composer outside the message scroll and fills the chat viewport on Android', async () => {
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelTopic="Un tema que no debe ocupar el chat"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    const keyboardView = view.container.queryAll(
      node => node.type === 'KeyboardAvoidingView',
    )[0];
    const scroll = view.container.queryAll(node => node.type === 'ScrollView')[0];
    expect(keyboardView?.props.behavior).toBe('height');
    expect(keyboardView?.props.keyboardVerticalOffset).toBe(-12);
    expect(scroll?.queryAll(node => node.type === 'TextInput')).toHaveLength(0);
    expect(
      scroll?.queryAll(
        node => node.props.accessibilityLabel === 'Compositor de mensajes',
      ),
    ).toHaveLength(0);
    expect(
      view.container.queryAll(node => node.props.accessibilityLabel === 'Canal #general'),
    ).toHaveLength(1);
    expect(
      scroll?.queryAll(node => node.props.accessibilityLabel === 'Canal #general'),
    ).toHaveLength(0);
    expect(
      view.container.queryAll(
        node => node.props.accessibilityLabel === 'Volver a Comunidad',
      ),
    ).toHaveLength(1);
    expect(text(view.container, 'Conectado')).toBeDefined();
    expect(
      view.container.queryAll(
        node => node.props.accessibilityLabel === 'Compositor de mensajes',
      ),
    ).toHaveLength(1);
    expect(text(view.container, 'Un tema que no debe ocupar el chat')).toBeUndefined();
    expect(text(view.container, 'Mensaje para #general')).toBeUndefined();
    await act(async () => view.unmount());
  });

  it('keeps padding-based keyboard avoidance on iOS', async () => {
    const platform = Platform as { OS: string };
    const previousPlatform = platform.OS;
    platform.OS = 'ios';
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => {
        view.render(
          <ChannelConversation
            serverName="Comunidad"
            serverId="server-1"
            channelName="general"
            channelId="channel-1"
            adapter={adapter}
            back={vi.fn()}
          />,
        );
      });

      const keyboardView = view.container.queryAll(
        node => node.type === 'KeyboardAvoidingView',
      )[0];
      expect(keyboardView?.props.behavior).toBe('padding');
      expect(keyboardView?.props.keyboardVerticalOffset).toBe(0);
      expect(
        view.container.queryAll(node => node.type === 'ScrollView')[0]?.props
          .automaticallyAdjustKeyboardInsets,
      ).toBe(true);
    } finally {
      await act(async () => view.unmount());
      platform.OS = previousPlatform;
    }
  });

  it('keeps a compact channel header without topic or composer copy', async () => {
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="random"
          channelTopic="Charlas sin tema fijo"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    expect(text(view.container, 'Charlas sin tema fijo')).toBeUndefined();
    expect(text(view.container, '# random')).toBeDefined();
    expect(
      text(view.container, 'Conversá con las personas de Comunidad.'),
    ).toBeUndefined();
    expect(
      view.container.queryAll(node =>
        node.children.some(child =>
          typeof child === 'string' ? child.includes('caracteres disponibles') : false,
        ),
      ),
    ).toHaveLength(0);
    const send = view.container
      .queryAll(node => node.props.accessibilityLabel === 'Enviar mensaje')
      .at(0);
    expect(send && text(send, '➤')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('shows recent history and loads older messages through the shared cursor', async () => {
    const message = (sequence: number): ChannelMessage => ({
      id: `message-${sequence}`,
      serverId: 'server-1',
      channelId: 'channel-1',
      authorId: 'user-1',
      clientMessageId: `client-${sequence}`,
      sequence,
      content: `Mensaje ${sequence}`,
      createdAt: '2026-09-25T00:00:00Z',
      own: false,
    });
    const loadHistory = vi
      .fn()
      .mockResolvedValueOnce({ messages: [message(2)], nextCursor: 2 })
      .mockResolvedValueOnce({ messages: [message(1)] });
    const adapter: ChannelMessagesAdapter = {
      loadHistory,
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    expect(text(view.container, 'Mensaje 2')).toBeDefined();
    await settle(() => press(view.container, 'Cargar mensajes anteriores'));
    expect(text(view.container, 'Mensaje 1')).toBeDefined();
    expect(loadHistory).toHaveBeenLastCalledWith({
      serverId: 'server-1',
      channelId: 'channel-1',
      before: 2,
    });
    await act(async () => view.unmount());
  });

  it('preserves a forbidden draft and reconnects to recheck current permission', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(
        new ChannelMessagesError(
          'No tenés permiso para enviar mensajes en este canal.',
          'forbidden',
        ),
      );
    const connect = vi.fn(async (_context, listener: ChannelMessagesListener) => {
      listener.onStatus('connected');
      return { send, close: vi.fn() };
    });
    const adapter: ChannelMessagesAdapter = { connect };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(text(view.container, 'Escribí un mensaje antes de enviarlo.')).toBeDefined();
    expect(send).not.toHaveBeenCalled();

    await settle(() => {
      const onChangeText: unknown = input(view.container).props.onChangeText;
      if (typeof onChangeText !== 'function') {
        throw new Error('Message composer does not accept text input');
      }
      onChangeText('Conservar este borrador');
    });
    await settle(() => press(view.container, 'Enviar mensaje'));

    expect(send).toHaveBeenCalledOnce();
    expect(input(view.container).props.value).toBe('Conservar este borrador');
    expect(input(view.container).props.editable).toBe(false);
    expect(text(view.container, 'No tenés permiso para usar este canal.')).toBeDefined();
    const sendButton = view.container
      .queryAll(node => typeof node.props.onPress === 'function')
      .find(node => node.props.accessibilityLabel === 'Enviar mensaje');
    expect(sendButton?.props.disabled).toBe(true);
    expect(text(view.container, 'Reintentar conexión')).toBeDefined();
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send).toHaveBeenCalledOnce();
    await settle(() => press(view.container, 'Reintentar conexión'));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(input(view.container).props.editable).toBe(true);
    const reconnectedSendButton = view.container
      .queryAll(node => typeof node.props.onPress === 'function')
      .find(node => node.props.accessibilityLabel === 'Enviar mensaje');
    expect(reconnectedSendButton?.props.disabled).toBe(false);

    await act(async () => view.unmount());
  });

  it('shows action-neutral permission feedback when channel subscription is denied', async () => {
    let channelListener: ChannelMessagesListener | undefined;
    const close = vi.fn();
    const send = vi.fn();
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        channelListener = listener;
        listener.onStatus('connected');
        return { send, close };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    await settle(() =>
      channelListener?.onError(
        new ChannelMessagesError('Private subscription detail', 'forbidden'),
      ),
    );

    expect(text(view.container, 'No tenés permiso para usar este canal.')).toBeDefined();
    expect(text(view.container, 'No tenés permiso para escribir acá.')).toBeUndefined();
    expect(input(view.container).props.editable).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    const sendButton = view.container
      .queryAll(node => typeof node.props.onPress === 'function')
      .find(node => node.props.accessibilityLabel === 'Enviar mensaje');
    expect(sendButton?.props.disabled).toBe(true);

    await act(async () => view.unmount());
  });

  it('creates a client UUID on native without a browser crypto global', async () => {
    vi.stubGlobal('crypto', undefined);
    const send = vi.fn(async (command: SendChannelMessage) => ({
      id: 'persisted-1',
      serverId: command.serverId,
      channelId: command.channelId,
      authorId: 'user-1',
      clientMessageId: command.clientMessageId,
      sequence: 1,
      content: command.content,
      createdAt: '2026-09-25T00:00:00Z',
      own: true,
    }));
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send, close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    await settle(() => {
      const onChangeText: unknown = input(view.container).props.onChangeText;
      if (typeof onChangeText !== 'function') {
        throw new Error('Message composer does not accept text input');
      }
      onChangeText('Mensaje desde Android');
    });
    await settle(() => press(view.container, 'Enviar mensaje'));

    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0].clientMessageId).toBe(nativeClientMessageId);
    expect(randomUUID).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0].clientMessageId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    await act(async () => view.unmount());
  });

  it('keeps a persisted message visible after live delivery fails', async () => {
    let emitError!: (failure: unknown) => void;
    const send = vi.fn(async (command: SendChannelMessage) => ({
      id: 'persisted-message',
      serverId: command.serverId,
      channelId: command.channelId,
      authorId: 'user-1',
      clientMessageId: command.clientMessageId,
      sequence: 1,
      content: command.content,
      createdAt: '2026-09-25T00:00:00Z',
      own: true,
    }));
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        emitError = listener.onError;
        listener.onStatus('connected');
        return { send, close: vi.fn() };
      },
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    await settle(() => {
      const onChangeText: unknown = input(view.container).props.onChangeText;
      if (typeof onChangeText !== 'function') {
        throw new Error('Message composer does not accept text input');
      }
      onChangeText('Este mensaje ya está guardado');
    });
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send).toHaveBeenCalledOnce();
    expect(text(view.container, 'Este mensaje ya está guardado')).toBeDefined();
    expect(input(view.container).props.value).toBe('');

    await settle(() =>
      emitError(new ChannelMessagesError('private upstream detail', 'delivery_failed')),
    );
    expect(text(view.container, 'Este mensaje ya está guardado')).toBeDefined();
    expect(
      text(
        view.container,
        'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
      ),
    ).toBeDefined();
    expect(text(view.container, 'private upstream detail')).toBeUndefined();
    expect(input(view.container).props.value).toBe('');
    const sendButton = view.container
      .queryAll(node => typeof node.props.onPress === 'function')
      .find(node => node.props.accessibilityLabel === 'Enviar mensaje');
    expect(sendButton?.props.disabled).toBe(true);
    await act(async () => view.unmount());
  });

  it('keeps an acknowledged message and retries a different uncertain draft with its original ID', async () => {
    const secondClientMessageId = '88888888-8888-4888-8888-888888888888';
    vi.mocked(randomUUID)
      .mockReturnValueOnce(nativeClientMessageId)
      .mockReturnValueOnce(secondClientMessageId);
    let currentListener: ChannelMessagesListener | undefined;
    let rejectPending: ((error: ChannelMessagesError) => void) | undefined;
    let sendCount = 0;
    const send = vi.fn((command: SendChannelMessage): Promise<ChannelMessage> => {
      sendCount += 1;
      if (sendCount === 2) {
        return new Promise((_resolve, reject) => {
          rejectPending = reject;
        });
      }
      return Promise.resolve({
        id: `persisted-${sendCount}`,
        serverId: command.serverId,
        channelId: command.channelId,
        authorId: 'user-1',
        clientMessageId: command.clientMessageId,
        sequence: sendCount,
        content: command.content,
        createdAt: '2026-09-25T00:00:00Z',
        own: true,
      });
    });
    const connect = vi.fn(async (_context, listener: ChannelMessagesListener) => {
      currentListener = listener;
      listener.onStatus('connected');
      return {
        send,
        close: () => {
          rejectPending?.(new ChannelMessagesError('', 'connection'));
          rejectPending = undefined;
        },
      };
    });
    const adapter: ChannelMessagesAdapter = { connect };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />,
      );
    });

    await settle(() => {
      const onChangeText: unknown = input(view.container).props.onChangeText;
      if (typeof onChangeText !== 'function') throw new Error('Composer is unavailable');
      onChangeText('Mensaje A confirmado');
    });
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(text(view.container, 'Mensaje A confirmado')).toBeDefined();

    await settle(() => {
      const onChangeText: unknown = input(view.container).props.onChangeText;
      if (typeof onChangeText !== 'function') throw new Error('Composer is unavailable');
      onChangeText('Mensaje B incierto');
    });
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send.mock.calls[1]?.[0].clientMessageId).toBe(secondClientMessageId);

    await settle(() =>
      currentListener?.onError(
        new ChannelMessagesError('private upstream detail', 'delivery_failed'),
      ),
    );
    expect(text(view.container, 'Mensaje A confirmado')).toBeDefined();
    expect(input(view.container).props.value).toBe('Mensaje B incierto');
    const liveDeliveryFeedback = text(
      view.container,
      'Se interrumpió la entrega en vivo. El resultado de un mensaje pendiente puede ser incierto.',
    );
    expect(text(view.container, 'private upstream detail')).toBeUndefined();

    await settle(() => press(view.container, 'Reintentar conexión'));
    expect(connect).toHaveBeenCalledTimes(2);
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send.mock.calls[2]?.[0].clientMessageId).toBe(secondClientMessageId);
    expect(vi.mocked(randomUUID)).toHaveBeenCalledTimes(2);
    await act(async () => view.unmount());
    expect(liveDeliveryFeedback).toBeDefined();
  });
});
