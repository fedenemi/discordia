import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  UserBlocksProvider,
  clearActiveSession,
  setActiveSession,
  type DirectMessagesViewModel,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { DirectMessages } from './DirectMessages';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return nativePresentation;
});
vi.mock('../servers/ServerControls', () => ({
  ServerButton: (props: object) => createElement('ServerButton', props),
}));
vi.mock('../../components/ui/Avatar', () => ({
  Avatar: () => createElement('Avatar'),
}));

afterEach(clearActiveSession);

it('requires confirmation before deleting an own message', async () => {
  const remove = vi.fn();
  const model: DirectMessagesViewModel = {
    conversations: [],
    selected: { userId: 'a', name: 'Ana' },
    messages: [{ id: 'm', author: 'Vos', content: 'Hola', own: true }],
    connection: 'connected',
    loadingConversations: false,
    loadingHistory: false,
    loadingMore: false,
    hasMoreConversations: false,
    hasMoreHistory: false,
    pending: false,
    uncertain: false,
    error: null,
    draft: '',
    select: vi.fn(),
    back: vi.fn(),
    loadMoreConversations: vi.fn(),
    loadMoreHistory: vi.fn(),
    setDraft: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    edit: vi.fn(),
    delete: remove,
  };
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => root.render(<DirectMessages model={model} />));
  const button = (title: string) =>
    root.container.queryAll(
      node => node.type === 'ServerButton' && node.props.title === title,
    )[0];
  const more = root.container.queryAll(
    node => node.props.accessibilityLabel === 'Acciones del mensaje',
  )[0];
  await act(async () => more.props.onPress());
  const deleteAction = root.container.queryAll(
    node => node.props.accessibilityLabel === 'Eliminar mensaje',
  )[0];
  await act(async () => deleteAction.props.onPress());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => button('Confirmar eliminación').props.onPress());
  expect(remove).toHaveBeenCalledWith('m');
  await act(async () => root.unmount());
});

it('reuses the accessible block confirmation from a direct conversation without hiding content', async () => {
  const recipient = {
    userId: '10000000-0000-4000-8000-000000000003',
    name: 'Ana',
  };
  setActiveSession({
    accessToken: 'access-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-08T00:00:00Z',
    identity: {
      userId: '10000000-0000-4000-8000-000000000001',
      sessionId: '10000000-0000-4000-8000-000000000002',
      isStaff: false,
    },
  });
  const userBlocks: UserBlocksAdapter = {
    list: vi.fn(async () => ({
      blocks: [{ userId: recipient.userId, blockedAt: '2026-11-06T00:00:00Z' }],
      nextCursor: null,
    })),
    state: vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
  };
  const model: DirectMessagesViewModel = {
    conversations: [{ id: 'conversation', recipient }],
    selected: recipient,
    messages: [{ id: 'message', author: 'Vos', content: 'Hola', own: true }],
    connection: 'connected',
    loadingConversations: false,
    loadingHistory: false,
    loadingMore: false,
    hasMoreConversations: false,
    hasMoreHistory: false,
    pending: false,
    uncertain: false,
    error:
      'El contacto privado no está disponible. Tu borrador y el historial se conservaron.',
    draft: 'Un borrador',
    select: vi.fn(),
    back: vi.fn(),
    loadMoreConversations: vi.fn(),
    loadMoreHistory: vi.fn(),
    setDraft: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
  };
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <UserBlocksProvider adapter={userBlocks}>
        <DirectMessages model={model} />
      </UserBlocksProvider>,
    ),
  );
  const contact = () =>
    root.container.queryAll(
      node => node.props.accessibilityLabel === 'Administrar contacto privado con Ana',
    )[0];
  const sheetButton = (title: string) =>
    root.container.queryAll(
      node => node.type === 'ServerButton' && node.props.title === title,
    )[0];
  expect(contact().props.style.flat(Infinity)).toContainEqual(
    expect.objectContaining({ minWidth: 48, minHeight: 48 }),
  );

  await act(async () => contact().props.onPress());
  await act(async () => Promise.resolve());
  expect(sheetButton('Cancelar')).toBeDefined();
  await act(async () => sheetButton('Cancelar').props.onPress());
  expect(userBlocks.block).not.toHaveBeenCalled();

  await act(async () => contact().props.onPress());
  await act(async () => Promise.resolve());
  await act(async () => sheetButton('Bloquear').props.onPress());
  await act(async () => Promise.resolve());
  expect(userBlocks.block).toHaveBeenCalledOnce();
  expect(
    root.container.queryAll(
      node => node.type === 'Text' && node.children.join('') === 'Hola',
    ),
  ).toHaveLength(1);
  expect(
    root.container.queryAll(
      node => node.type === 'TextInput' && node.props.value === 'Un borrador',
    ),
  ).toHaveLength(1);
  expect(
    root.container.queryAll(
      node =>
        node.props.accessibilityRole === 'alert' &&
        node.children.join('').includes('El contacto privado no está disponible.'),
    ),
  ).toHaveLength(1);
  expect(
    root.container.queryAll(node => node.props.accessibilityLabel === 'Enviar mensaje')[0]
      .props.disabled,
  ).toBe(false);
  await act(async () => contact().props.onPress());
  await act(async () => Promise.resolve());
  expect(sheetButton('Desbloquear')).toBeDefined();
  await act(async () => sheetButton('Desbloquear').props.onPress());
  await act(async () => Promise.resolve());
  expect(userBlocks.unblock).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
