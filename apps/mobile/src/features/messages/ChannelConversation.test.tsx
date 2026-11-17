import {
  act,
  createElement,
  useImperativeHandle,
  type PropsWithChildren,
  type Ref,
} from 'react';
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
  setActiveSession,
  clearActiveSession,
} from '@discordia/shared';

import { ChannelConversation } from './ChannelConversation';

const { nativeClientMessageId, keyboardListeners, scrollTo, scrollToEnd } = vi.hoisted(
  () => ({
    nativeClientMessageId: '77777777-7777-4777-8777-777777777777',
    keyboardListeners: new Map<string, () => void>(),
    scrollTo: vi.fn(),
    scrollToEnd: vi.fn(),
  }),
);

vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => nativeClientMessageId),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function ScrollHost({
    children,
    ref,
    ...props
  }: PropsWithChildren<Record<string, unknown>>) {
    useImperativeHandle(ref as Ref<unknown>, () => ({ scrollTo, scrollToEnd }), []);
    return createElement('ScrollView', props, children);
  }
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ...nativePresentation,
    ActivityIndicator: host('ActivityIndicator'),
    AppState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
    Keyboard: {
      addListener: (name: string, listener: () => void) => {
        keyboardListeners.set(name, listener);
        return { remove: () => keyboardListeners.delete(name) };
      },
    },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    Modal: host('Modal'),
    ScrollView: ScrollHost,
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

afterEach(() => {
  keyboardListeners.clear();
  vi.useRealTimers();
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
  it('keeps the composer outside the message scroll and accounts for Android safe areas', async () => {
    const adapter: ChannelMessagesAdapter = {
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), close: vi.fn() };
      },
    };
    const observeReading = vi.fn();
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ChannelConversation
          observeReading={observeReading}
          topInset={84}
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelTopic="Un tema que no debe ocupar el chat"
          channelId="channel-1"
          adapter={adapter}
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      );
    });

    const keyboardView = view.container.queryAll(
      node => node.type === 'KeyboardAvoidingView',
    )[0];
    const scroll = view.container.queryAll(
      node => node.type === 'ScrollView' && typeof node.props.onScroll === 'function',
    )[0];
    expect(observeReading).not.toHaveBeenCalled();
    keyboardView?.props.onTouchStart();
    scroll?.props.onScrollBeginDrag();
    expect(observeReading).toHaveBeenCalledTimes(2);
    expect(keyboardView?.props.behavior).toBe('height');
    expect(keyboardView?.props.keyboardVerticalOffset).toBe(84);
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
    expect(text(view.container, 'Un tema que no debe ocupar el chat')).toBeDefined();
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
            reconnectDelaysMs={[]}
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

  it('shows the saved topic in the compact channel header without composer copy', async () => {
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
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      );
    });

    expect(text(view.container, 'Charlas sin tema fijo')).toBeDefined();
    const topicRegion = view.container.queryAll(
      node =>
        node.type === 'ScrollView' && node.props.accessibilityLabel === 'Tema del canal',
    )[0];
    expect(topicRegion.props.style.maxHeight).toBe(96);
    expect(text(view.container, 'random')).toBeDefined();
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
          reconnectDelaysMs={[]}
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
      signal: expect.any(AbortSignal),
    });
    await act(async () => view.unmount());
  });

  it('shows a filter rejection beside the retained composer draft', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(new ChannelMessagesError('', 'forbidden_word'));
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
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      );
    });
    await settle(() => input(view.container).props.onChangeText('Palabra prohibida'));
    await settle(() => press(view.container, 'Enviar mensaje'));
    const composer = view.container.queryAll(
      node => node.props.accessibilityLabel === 'Compositor de mensajes',
    )[0];
    expect(
      text(composer, 'El mensaje contiene una palabra prohibida por este servidor.'),
    ).toBeDefined();
    expect(input(view.container).props.value).toBe('Palabra prohibida');
    expect(input(view.container).props.editable).toBe(true);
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
          reconnectDelaysMs={[]}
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
    expect(text(view.container, 'Reintentar')).toBeDefined();
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send).toHaveBeenCalledOnce();
    await settle(() => press(view.container, 'Reintentar'));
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
          reconnectDelaysMs={[]}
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
          reconnectDelaysMs={[]}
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
          reconnectDelaysMs={[]}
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
          reconnectDelaysMs={[]}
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

    await settle(() => press(view.container, 'Reintentar'));
    expect(connect).toHaveBeenCalledTimes(2);
    await settle(() => press(view.container, 'Enviar mensaje'));
    expect(send.mock.calls[2]?.[0].clientMessageId).toBe(secondClientMessageId);
    expect(vi.mocked(randomUUID)).toHaveBeenCalledTimes(2);
    await act(async () => view.unmount());
    expect(liveDeliveryFeedback).toBeDefined();
  });
});

describe('Android message editing controls', () => {
  it('keeps the selected editor visible when the keyboard opens or is already open', async () => {
    const original: ChannelMessage = {
      id: 'own-message',
      serverId: 'server-1',
      channelId: 'channel-1',
      authorId: 'author-1',
      clientMessageId: 'client-1',
      sequence: 1,
      content: 'Original',
      createdAt: '2026-09-25T00:00:00Z',
      own: true,
    };
    const adapter: ChannelMessagesAdapter = {
      loadHistory: async () => ({ messages: [original] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return { send: vi.fn(), edit: vi.fn(), close: vi.fn() };
      },
    };
    const view = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      view.render(
        <ChannelConversation
          serverName="Community"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      ),
    );
    vi.useFakeTimers();
    const viewport = view.container.queryAll(node => node.type === 'ScrollView')[0];
    const list = view.container.queryAll(
      node => node.props.accessibilityLabel === 'Mensajes de general',
    )[0];
    const row = view.container
      .queryAll(
        node =>
          node.type === 'View' &&
          node.props.collapsable !== false &&
          Boolean(text(node, 'Original')) &&
          typeof node.props.onLayout === 'function',
      )
      .find(node => node !== list)!;
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { y, height, x: 0, width: 320 } },
    });
    try {
      await settle(() => press(view.container, 'Acciones del mensaje 1'));
      await settle(() => {
        viewport.props.onLayout(layout(0, 400));
        list.props.onLayout(layout(40, 800));
        row.props.onLayout(layout(600, 120));
        keyboardListeners.get('keyboardDidShow')!();
        press(view.container, 'Editar mensaje');
      });
      await settle(() => vi.runOnlyPendingTimers());
      const editor = view.container.queryAll(
        node =>
          node.type === 'TextInput' && node.props.accessibilityLabel === 'Editar mensaje',
      )[0];
      expect(editor?.props.autoFocus).toBe(true);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 628, animated: false });
      expect(scrollToEnd).not.toHaveBeenCalled();
      scrollTo.mockClear();
      await settle(() => {
        keyboardListeners.get('keyboardDidShow')!();
        viewport.props.onLayout(layout(0, 240));
      });
      await settle(() => vi.runOnlyPendingTimers());
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 628, animated: false });
      expect(scrollToEnd).not.toHaveBeenCalled();
      await settle(() => press(view.container, 'Cancelar edición'));
      await settle(() => keyboardListeners.get('keyboardDidShow')!());
      await settle(() => vi.runOnlyPendingTimers());
      expect(scrollToEnd).toHaveBeenCalledOnce();
    } finally {
      await settle(() => view.unmount());
      expect(keyboardListeners.has('keyboardDidShow')).toBe(false);
    }
  });
  it('edits own messages, cancels, preserves the composer and displays live revisions', async () => {
    const original: ChannelMessage = {
      id: 'own-message',
      serverId: 'server-1',
      channelId: 'channel-1',
      authorId: 'author-1',
      clientMessageId: 'client-1',
      sequence: 1,
      content: 'Original',
      createdAt: '2026-09-25T00:00:00Z',
      own: true,
    };
    let listener!: ChannelMessagesListener;
    const edit = vi.fn(async (command: { content: string }) => ({
      ...original,
      content: command.content,
      revision: 1,
      editedAt: '2026-10-05T12:00:00Z',
    }));
    const adapter: ChannelMessagesAdapter = {
      loadHistory: async () => ({
        messages: [
          original,
          {
            ...original,
            id: 'foreign',
            clientMessageId: 'client-2',
            sequence: 2,
            content: 'Foreign',
            own: false,
          },
        ],
      }),
      async connect(_context, next) {
        listener = next;
        next.onStatus('connected');
        return { send: vi.fn(), edit, close: vi.fn() };
      },
    };
    const view = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      view.render(
        <ChannelConversation
          serverName="Community"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      ),
    );
    const editorInput = () =>
      view.container
        .queryAll(node => node.type === 'TextInput')
        .find(node => node.props.accessibilityLabel === 'Editar mensaje')!;
    try {
      expect(
        view.container.queryAll(
          node =>
            node.type === 'Pressable' &&
            node.props.accessibilityLabel === 'Acciones del mensaje 1',
        ),
      ).toHaveLength(1);
      await settle(() => input(view.container).props.onChangeText('New draft'));
      await settle(() => press(view.container, 'Acciones del mensaje 1'));
      await settle(() => press(view.container, 'Editar mensaje'));
      expect(editorInput().props.value).toBe('Original');
      await settle(() => editorInput().props.onChangeText('Discard'));
      await settle(() => press(view.container, 'Cancelar edición'));
      expect(edit).not.toHaveBeenCalled();
      await settle(() => press(view.container, 'Acciones del mensaje 1'));
      await settle(() => press(view.container, 'Editar mensaje'));
      await settle(() => editorInput().props.onChangeText(' '));
      await settle(() => press(view.container, 'Guardar mensaje'));
      expect(text(view.container, 'Escribí un mensaje antes de enviarlo.')).toBeDefined();
      edit.mockRejectedValueOnce(new ChannelMessagesError('', 'not_found'));
      await settle(() => editorInput().props.onChangeText('Keep draft'));
      await settle(() => press(view.container, 'Guardar mensaje'));
      expect(editorInput().props.value).toBe('Keep draft');
      expect(
        text(view.container, 'Este mensaje ya no está disponible para editar.'),
      ).toBeDefined();
      await settle(() => press(view.container, 'Guardar mensaje'));
      expect(text(view.container, 'Keep draft')).toBeDefined();
      expect(text(view.container, 'editado')).toBeDefined();
      expect(input(view.container).props.value).toBe('New draft');
      await settle(() =>
        listener.onMessage({
          ...original,
          revision: 2,
          editedAt: '2026-10-05T13:00:00Z',
          content: 'Newest',
        }),
      );
      expect(text(view.container, 'Newest')).toBeDefined();
      expect(text(view.container, 'Keep draft')).toBeUndefined();
    } finally {
      await settle(() => view.unmount());
    }
  });
});

it('selects an existing reaction and preserves the message composer', async () => {
  const original: ChannelMessage = {
    id: 'm',
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'other',
    clientMessageId: 'i',
    sequence: 1,
    content: 'Hola',
    createdAt: '2026-11-02T00:00:00Z',
    own: false,
    reactionsRevision: 1,
    reactions: [
      { emoji: { kind: 'unicode', value: '🦀' }, count: 1, reactedByMe: false },
    ],
  };
  const setReaction = vi.fn(async () => ({
    serverId: 'server-1',
    channelId: 'channel-1',
    messageId: 'm',
    sequence: 1,
    emoji: { kind: 'unicode' as const, value: '🦀' },
    count: 2,
    userId: 'me',
    reactedByUser: true,
    own: true,
    reactionsRevision: 2,
  }));
  const adapter: ChannelMessagesAdapter = {
    async loadHistory() {
      return { messages: [original] };
    },
    async connect(_context, listener) {
      listener.onStatus('connected');
      return { send: vi.fn(), setReaction, close: vi.fn() };
    },
  };
  const view = createRoot({ textComponentTypes: ['Text'] });
  try {
    await settle(() =>
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          reconnectDelaysMs={[]}
          back={vi.fn()}
        />,
      ),
    );
    await settle(() => input(view.container).props.onChangeText('Borrador'));
    await settle(() => press(view.container, 'Acciones del mensaje 1'));
    await settle(() => press(view.container, 'Reaccionar'));
    await settle(() => press(view.container, 'Reaccionar con 🦀'));
    expect(setReaction).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm',
        emoji: { kind: 'unicode', value: '🦀' },
        reacted: true,
      }),
    );
    expect(input(view.container).props.value).toBe('Borrador');
    expect(
      view.container.queryAll(node => node.props.accessibilityState?.selected === true),
    ).not.toHaveLength(0);
  } finally {
    await settle(() => view.unmount());
  }
});

it('renders member avatar and display name when summaries reader resolves them', async () => {
  setActiveSession({
    accessToken: 'test-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-08T00:00:00Z',
    identity: { userId: 'me', sessionId: 'sess-1', isStaff: false },
  });
  const message: ChannelMessage = {
    id: 'message-1',
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'author-123',
    clientMessageId: 'client-1',
    sequence: 1,
    content: 'Hola mundo',
    createdAt: '2026-09-25T00:00:00Z',
    own: false,
  };
  const adapter: ChannelMessagesAdapter = {
    async loadHistory() {
      return { messages: [message] };
    },
    async connect(_context, listener) {
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    },
  };
  const summariesReader = vi.fn(
    async () =>
      new Map([
        [
          'author-123',
          { displayName: 'Carlos', avatarUrl: 'https://cdn.discordia/carlos.png' },
        ],
      ]),
  );
  const view = createRoot({ textComponentTypes: ['Text'] });
  try {
    await settle(() =>
      view.render(
        <ChannelConversation
          serverName="Comunidad"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          reconnectDelaysMs={[]}
          profileSummariesReader={summariesReader}
          back={vi.fn()}
        />,
      ),
    );
    await settle(() => undefined);
    expect(text(view.container, 'Carlos')).toBeDefined();
    const images = view.container.queryAll(
      node =>
        node.type === 'Image' &&
        node.props.source?.uri === 'https://cdn.discordia/carlos.png',
    );
    expect(images).toHaveLength(1);
  } finally {
    await settle(() => view.unmount());
    clearActiveSession();
  }
});
