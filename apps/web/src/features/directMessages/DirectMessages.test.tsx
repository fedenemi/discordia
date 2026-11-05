import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DirectMessagesViewModel } from '@discordia/shared';
import { DirectMessages } from './DirectMessages';

afterEach(cleanup);
const recipient = { userId: 'account-1', name: 'Ana' };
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
