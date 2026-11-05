import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
  type DeleteChannelMessage,
} from '@discordia/shared';
import { ChannelConversation } from './ChannelConversation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn(() => 'client') }));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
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
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles },
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    AppState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
  };
});
const roots: Root[] = [];
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
});
const own: ChannelMessage = {
  id: 'own',
  serverId: 'server',
  channelId: 'channel',
  authorId: 'author',
  clientMessageId: 'client-own',
  sequence: 1,
  content: 'Own message',
  createdAt: '2026-10-07T00:00:00Z',
  own: true,
};
const foreign: ChannelMessage = {
  ...own,
  id: 'foreign',
  authorId: 'other-author',
  clientMessageId: 'client-foreign',
  sequence: 2,
  content: 'Foreign message',
  own: false,
};
const tombstone = (message: ChannelMessage): ChannelMessage => ({
  ...message,
  content: null,
  revision: 1,
  deletedAt: '2026-10-07T01:00:00Z',
});
function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}
function button(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === label || text(node, label));
  if (!target) throw new Error(`Button missing: ${label}`);
  return target;
}
async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}
async function fixture(moderator = false) {
  let listener!: ChannelMessagesListener;
  const remove = vi.fn(async (command: DeleteChannelMessage): Promise<ChannelMessage> =>
    tombstone(command.messageId === own.id ? own : foreign),
  );
  const adapter: ChannelMessagesAdapter = {
    loadHistory: async () => ({ messages: [own, foreign] }),
    async connect(_context, next) {
      listener = next;
      next.onStatus('connected');
      return { send: vi.fn(), edit: vi.fn(), delete: remove, close: vi.fn() };
    },
  };
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await settle(() =>
    view.render(
      <ChannelConversation
        serverName="Community"
        serverId="server"
        channelId="channel"
        channelName="general"
        adapter={adapter}
        canManageMessages={moderator}
        back={vi.fn()}
      />,
    ),
  );
  return { view, remove, emit: (message: ChannelMessage) => listener.onMessage(message) };
}
async function selectDelete(view: Root, sequence = 1) {
  await settle(() =>
    button(view.container, `Acciones del mensaje ${sequence}`).props.onPress(),
  );
  await settle(() => button(view.container, 'Eliminar mensaje').props.onPress());
}

describe('Android native message deletion controls', () => {
  it('presents native author actions and cancel/back without issuing a command', async () => {
    const test = await fixture();
    await settle(() =>
      button(test.view.container, 'Acciones del mensaje 2').props.onPress(),
    );
    expect(text(test.view.container, 'Mensaje directo')).toBeDefined();
    expect(text(test.view.container, 'Eliminar mensaje')).toBeUndefined();
    await settle(() =>
      test.view.container
        .queryAll(node => node.type === 'Modal')[0]
        .props.onRequestClose(),
    );
    const trigger = button(test.view.container, 'Acciones del mensaje 1');
    expect(trigger.props.style.flat()).toContainEqual(
      expect.objectContaining({ minWidth: 48, minHeight: 48 }),
    );
    await selectDelete(test.view);
    expect(text(test.view.container, 'Eliminar mensaje')).toBeDefined();
    expect(
      text(test.view.container, 'Se eliminará para todos y no se podrá recuperar.'),
    ).toBeDefined();
    const modal = test.view.container.queryAll(node => node.type === 'Modal')[0];
    await settle(() => modal.props.onRequestClose());
    expect(test.remove).not.toHaveBeenCalled();
    expect(text(test.view.container, own.content!)).toBeDefined();
    await selectDelete(test.view);
    await settle(() => button(test.view.container, 'Cancelar').props.onPress());
    expect(test.remove).not.toHaveBeenCalled();
  });
  it('shows foreign deletion to a moderator without editing and applies its ACK', async () => {
    const test = await fixture(true);
    await settle(() =>
      button(test.view.container, 'Acciones del mensaje 2').props.onPress(),
    );
    expect(text(test.view.container, 'Editar mensaje')).toBeUndefined();
    await settle(() => button(test.view.container, 'Eliminar mensaje').props.onPress());
    await settle(() => button(test.view.container, 'Eliminar').props.onPress());
    expect(test.remove).toHaveBeenCalledWith({
      channelId: 'channel',
      messageId: 'foreign',
    });
    expect(text(test.view.container, foreign.content!)).toBeUndefined();
    expect(text(test.view.container, own.content!)).toBeDefined();
  });
  it('blocks duplicates and native Back while pending and keeps the keyboard composer draft', async () => {
    const test = await fixture();
    let resolve!: (message: ChannelMessage) => void;
    test.remove.mockImplementationOnce(
      () =>
        new Promise(complete => {
          resolve = complete;
        }),
    );
    const composer = test.view.container.queryAll(node => node.type === 'TextInput')[0];
    await settle(() => composer.props.onChangeText('Preserved draft'));
    await selectDelete(test.view);
    await settle(() => button(test.view.container, 'Eliminar').props.onPress());
    expect(button(test.view.container, 'Cancelar').props.disabled).toBe(true);
    const modal = test.view.container.queryAll(node => node.type === 'Modal')[0];
    await settle(() => modal.props.onRequestClose());
    expect(text(test.view.container, 'Eliminar mensaje')).toBeDefined();
    await settle(() => button(test.view.container, 'Eliminando…').props.onPress());
    expect(test.remove).toHaveBeenCalledOnce();
    expect(text(test.view.container, own.content!)).toBeDefined();
    await settle(() => resolve(tombstone(own)));
    expect(text(test.view.container, own.content!)).toBeUndefined();
    expect(
      test.view.container.queryAll(node => node.type === 'TextInput')[0].props.value,
    ).toBe('Preserved draft');
  });
  it('keeps a safe failure visible and permits an explicit retry', async () => {
    const test = await fixture();
    test.remove.mockRejectedValueOnce(
      new ChannelMessagesError('private detail', 'unavailable'),
    );
    await selectDelete(test.view);
    await settle(() => button(test.view.container, 'Eliminar').props.onPress());
    expect(
      text(
        test.view.container,
        'No pudimos eliminar este mensaje. Actualizá la conversación o intentá nuevamente.',
      ),
    ).toBeDefined();
    expect(text(test.view.container, 'private detail')).toBeUndefined();
    expect(text(test.view.container, own.content!)).toBeDefined();
    await settle(() => button(test.view.container, 'Eliminar').props.onPress());
    expect(text(test.view.container, own.content!)).toBeUndefined();
  });
  it('closes its native confirmation when another session deletes the message', async () => {
    const test = await fixture();
    await selectDelete(test.view);
    await settle(() => test.emit(tombstone(own)));
    expect(text(test.view.container, 'Eliminar mensaje')).toBeUndefined();
    expect(text(test.view.container, 'El mensaje fue eliminado.')).toBeDefined();
    expect(test.remove).not.toHaveBeenCalled();
  });
});
