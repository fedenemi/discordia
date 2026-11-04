import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import type { DirectMessagesViewModel } from '@discordia/shared';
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
