import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelMessagesError, type ChannelMessagesAdapter } from '@discordia/shared';

import { ChannelConversation } from './ChannelConversation';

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
});

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function press(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(node => text(node, label));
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
  it('validates the composer, preserves a failed draft, and disables after forbidden', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(
        new ChannelMessagesError(
          'No tenés permiso para enviar mensajes en este canal.',
          'forbidden',
        ),
      );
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
    expect(
      text(view.container, 'No tenés permiso para enviar mensajes en este canal.'),
    ).toBeDefined();
    const sendButton = view.container
      .queryAll(node => typeof node.props.onPress === 'function')
      .find(node => text(node, 'Enviar mensaje'));
    expect(sendButton?.props.disabled).toBe(true);

    await act(async () => view.unmount());
  });
});
