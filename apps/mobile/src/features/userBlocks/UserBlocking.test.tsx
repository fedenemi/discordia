import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UserBlocksProvider,
  clearActiveSession,
  setActiveSession,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { BlockedUsersPanel } from './BlockedUsersPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn(() => 'client') }));
vi.mock('../../core/mobileProfileNamesReader', () => ({
  getMobileProfileNamesReader: () => undefined,
}));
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
    StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    AppState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
  };
});

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};
const foreign: ChannelMessage = {
  id: 'foreign',
  serverId: 'server',
  channelId: 'channel',
  authorId: id(3),
  clientMessageId: 'client-foreign',
  sequence: 1,
  content: 'Mensaje anterior conservado',
  createdAt: '2026-10-20T00:00:00Z',
  own: false,
};
const roots: Root[] = [];

function blocks(overrides: Partial<UserBlocksAdapter> = {}): UserBlocksAdapter {
  return {
    list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
    ...overrides,
  };
}

function messages(): ChannelMessagesAdapter {
  return {
    loadHistory: vi.fn(async () => ({ messages: [foreign] })),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return {
        send: vi.fn(),
        edit: vi.fn(),
        delete: vi.fn(),
        close: vi.fn(),
      };
    }),
  };
}

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function buttons(root: TestInstance, label: string) {
  return root
    .queryAll(node => node.type === 'Pressable')
    .filter(
      node => node.props.accessibilityLabel === label || Boolean(text(node, label)),
    );
}

function button(root: TestInstance, label: string) {
  const target = buttons(root, label)[0];
  if (!target) throw new Error(`Button missing: ${label}`);
  return target;
}

async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function showConversation(userBlocks: UserBlocksAdapter) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await settle(() =>
    view.render(
      <UserBlocksProvider adapter={userBlocks}>
        <ChannelConversation
          serverName="Community"
          serverId="server"
          channelId="channel"
          channelName="general"
          adapter={messages()}
          back={vi.fn()}
        />
      </UserBlocksProvider>,
    ),
  );
  return view;
}

beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  clearActiveSession();
});

describe('Android user blocking', () => {
  it('opens from a message author, cancels, and reports only a confirmed block', async () => {
    const userBlocks = blocks({
      list: vi.fn(async () => ({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
        nextCursor: null,
      })),
      state: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    });
    const view = await showConversation(userBlocks);
    const trigger = button(view.container, 'Acciones del mensaje 1');
    expect(trigger.props.style.flat()).toContainEqual(
      expect.objectContaining({ minWidth: 48, minHeight: 48 }),
    );
    await settle(() => trigger.props.onPress());
    await settle(() =>
      button(view.container, 'Bloquear o desbloquear usuario').props.onPress(),
    );
    expect(text(view.container, 'Bloquear a Usuario')).toBeDefined();
    await settle(() => button(view.container, 'Cancelar').props.onPress());
    expect(userBlocks.block).not.toHaveBeenCalled();

    await settle(() => trigger.props.onPress());
    await settle(() =>
      button(view.container, 'Bloquear o desbloquear usuario').props.onPress(),
    );
    await settle(() => button(view.container, 'Bloquear').props.onPress());
    expect(userBlocks.block).toHaveBeenCalledOnce();
    expect(userBlocks.state).toHaveBeenCalledTimes(2);
    expect(
      text(
        view.container,
        'Bloqueaste a Usuario. No podrá iniciar contacto privado; los canales del servidor no cambian.',
      ),
    ).toBeDefined();
    expect(text(view.container, foreign.content!)).toBeDefined();
    expect(view.container.queryAll(node => node.type === 'TextInput')).toHaveLength(1);
  });

  it('lists a block and removes it after authoritative confirmation', async () => {
    const userBlocks = blocks({
      list: vi
        .fn()
        .mockResolvedValueOnce({
          blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ blocks: [], nextCursor: null }),
      state: vi.fn(async () => false),
    });
    const view = createRoot({ textComponentTypes: ['Text'] });
    roots.push(view);
    await settle(() =>
      view.render(
        <UserBlocksProvider adapter={userBlocks}>
          <BlockedUsersPanel />
        </UserBlocksProvider>,
      ),
    );
    expect(text(view.container, id(3))).toBeDefined();
    await settle(() => button(view.container, 'Desbloquear').props.onPress());
    const confirmations = buttons(view.container, 'Desbloquear');
    await settle(() => confirmations.at(-1)!.props.onPress());
    expect(text(view.container, 'No bloqueaste a ningún usuario.')).toBeDefined();
    expect(userBlocks.unblock).toHaveBeenCalledOnce();
    expect(userBlocks.list).toHaveBeenCalledTimes(2);
  });

  it('locks cancellation and duplicate confirmation while pending', async () => {
    let finish!: () => void;
    const userBlocks = blocks({
      list: vi.fn(async () => ({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
        nextCursor: null,
      })),
      state: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      block: vi.fn(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          }),
      ),
    });
    const view = await showConversation(userBlocks);
    await settle(() => button(view.container, 'Acciones del mensaje 1').props.onPress());
    await settle(() =>
      button(view.container, 'Bloquear o desbloquear usuario').props.onPress(),
    );
    await settle(() => button(view.container, 'Bloquear').props.onPress());
    expect(button(view.container, 'Cancelar').props.disabled).toBe(true);
    expect(button(view.container, 'Confirmando…').props.disabled).toBe(true);
    const modal = view.container.queryAll(node => node.type === 'Modal').at(-1)!;
    await settle(() => modal.props.onRequestClose());
    expect(text(view.container, 'Bloquear a Usuario')).toBeDefined();
    expect(userBlocks.block).toHaveBeenCalledOnce();
    await settle(() => finish());
    expect(text(view.container, 'Bloquear a Usuario')).toBeUndefined();
  });
});
