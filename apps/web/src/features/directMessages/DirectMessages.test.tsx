import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  UserBlocksProvider,
  clearActiveSession,
  setActiveSession,
  type DirectMessagesViewModel,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { DirectMessages } from './DirectMessages';

afterEach(() => {
  cleanup();
  clearActiveSession();
});
const recipient = { userId: 'account-1', name: 'Ana' };
const directRecipient = {
  userId: '10000000-0000-4000-8000-000000000003',
  name: 'Ana',
};
const session = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '10000000-0000-4000-8000-000000000001',
    sessionId: '10000000-0000-4000-8000-000000000002',
    isStaff: false,
  },
};
function blocks(overrides: Partial<UserBlocksAdapter>): UserBlocksAdapter {
  return {
    list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
    ...overrides,
  };
}
function fixture(): DirectMessagesViewModel {
  return {
    conversations: [{ id: 'conversation-1', recipient }],
    selected: recipient,
    messages: [{ id: 'message-1', author: 'Vos', content: 'Hola', own: true }],
    connection: 'connected',
    loadingConversations: false,
    loadingHistory: false,
    loadingMore: false,
    hasMoreConversations: true,
    hasMoreHistory: true,
    pending: false,
    uncertain: false,
    error: null,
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
}
it('renders supplied order, pages, and sends through callbacks', () => {
  const model = fixture();
  render(<DirectMessages model={model} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ana' }));
  expect(model.select).toHaveBeenCalledWith(recipient);
  fireEvent.click(screen.getByText('Cargar más conversaciones'));
  fireEvent.click(screen.getByText('Cargar más mensajes'));
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(model.loadMoreConversations).toHaveBeenCalledOnce();
  expect(model.loadMoreHistory).toHaveBeenCalledOnce();
  expect(model.send).toHaveBeenCalledOnce();
});
it('requires confirmation to delete and preserves the controlled draft on error', () => {
  const model = { ...fixture(), error: 'No se pudo enviar', pending: true };
  render(<DirectMessages model={model} />);
  expect(screen.getByLabelText('Mensaje para Ana')).toHaveValue('Un borrador');
  expect(screen.getByRole('button', { name: 'Enviando…' })).toBeDisabled();
  cleanup();
  render(<DirectMessages model={{ ...model, pending: false }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
  expect(model.delete).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  );
  expect(model.delete).toHaveBeenCalledWith('message-1');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(model.retry).toHaveBeenCalledOnce();
});
it('opens a provisional recipient without adding it to the supplied list', () => {
  const model = { ...fixture(), conversations: [], messages: [] };
  render(<DirectMessages model={model} />);
  expect(
    screen.getByText('Empezá la conversación con un mensaje.'),
  ).toBeInTheDocument();
  expect(screen.getByLabelText('Mensaje para Ana')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ana' })).not.toBeInTheDocument();
});

it('sends with Enter, keeps Shift+Enter and composition for text input, and respects pending state', () => {
  const model = fixture();
  const view = render(<DirectMessages model={model} />);
  const input = screen.getByLabelText('Mensaje para Ana');
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(model.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(model.send).toHaveBeenCalledOnce();
  view.rerender(<DirectMessages model={{ ...model, pending: true }} />);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(model.send).toHaveBeenCalledOnce();
});

it('edits inline with Enter, preserves Shift+Enter, and dismisses with Escape', () => {
  const model = fixture();
  render(<DirectMessages model={model} />);
  fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
  const editor = screen.getByRole('textbox', { name: 'Editar mensaje' });
  fireEvent.change(editor, { target: { value: 'Corregido' } });
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
  expect(model.edit).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(model.edit).toHaveBeenCalledWith('message-1', 'Corregido');
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(
    screen.queryByRole('textbox', { name: 'Editar mensaje' }),
  ).not.toBeInTheDocument();
});
it('keeps deletion confirmation open while pending and offers recovery on error', () => {
  const model = fixture();
  const view = render(<DirectMessages model={model} />);
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  );
  view.rerender(<DirectMessages model={{ ...model, pending: true }} />);
  expect(
    screen.getByRole('dialog', { name: 'Eliminar mensaje' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  ).toBeDisabled();
  view.rerender(
    <DirectMessages
      model={{ ...model, uncertain: true, error: 'Revisá la conexión' }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Recuperar conexión' }));
  expect(model.retry).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('blocks from the direct header while preserving history, draft, and composer access', async () => {
  setActiveSession(session);
  const userBlocks = blocks({
    state: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
  });
  const model = {
    ...fixture(),
    selected: directRecipient,
    conversations: [{ id: 'conversation-1', recipient: directRecipient }],
    error:
      'El contacto privado no está disponible. Tu borrador y el historial se conservaron.',
  };
  render(
    <UserBlocksProvider adapter={userBlocks}>
      <DirectMessages model={model} />
    </UserBlocksProvider>,
  );
  const action = screen.getByRole('button', {
    name: 'Administrar contacto privado con Ana',
  });
  action.focus();
  fireEvent.click(action);
  const dialog = await screen.findByRole('dialog');
  expect(
    await within(dialog).findByRole('heading', { name: '¿Bloquear a Ana?' }),
  ).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  expect(action).toHaveFocus();
  expect(userBlocks.block).not.toHaveBeenCalled();

  fireEvent.click(action);
  fireEvent.click(
    await within(await screen.findByRole('dialog')).findByRole('button', {
      name: 'Bloquear',
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(userBlocks.block).toHaveBeenCalledOnce();
  expect(screen.getByText('Hola')).toBeInTheDocument();
  expect(screen.getByLabelText('Mensaje para Ana')).toHaveValue('Un borrador');
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'El contacto privado no está disponible.',
  );
});

it('unblocks the selected direct participant through the same header action', async () => {
  setActiveSession(session);
  const userBlocks = blocks({
    state: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
  });
  render(
    <UserBlocksProvider adapter={userBlocks}>
      <DirectMessages
        model={{
          ...fixture(),
          selected: directRecipient,
          conversations: [{ id: 'conversation-1', recipient: directRecipient }],
        }}
      />
    </UserBlocksProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Administrar contacto privado con Ana',
    }),
  );
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Desbloquear' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(userBlocks.unblock).toHaveBeenCalledOnce();
  expect(screen.getByText('Hola')).toBeInTheDocument();
});
