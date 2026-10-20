import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  MessageSearchError,
  type MessageSearchReader,
} from '@discordia/shared';
import { deferred } from '../../../../../packages/shared/src/roles/testFixtures';
import {
  authorId,
  item,
  searchServer,
  session,
} from '../../../../../packages/shared/src/messages/messageSearch.testFixtures';
import {
  memberAdapter,
  memberPage,
} from '../../../../../packages/shared/src/roles/memberRoleTestFixtures';
import { MessageSearchEntry } from './MessageSearch';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const reader = () =>
  vi.fn<MessageSearchReader>(async () => ({ items: [item], nextCursor: null }));
const text = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox', { name: 'Texto' }), {
    target: { value },
  });
const search = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
function open(read = reader()) {
  const rendered = render(
    <MessageSearchEntry server={searchServer} reader={read} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Buscar mensajes' }));
  return { ...rendered, read };
}

describe('Web server message search', () => {
  it('refines a search using an author from results without roster permission', async () => {
    const { read } = open();
    text('Hola');
    search();
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Filtrar por autor ${authorId}`,
      }),
    );
    expect(screen.queryByText(item.content)).not.toBeInTheDocument();
    search();
    await screen.findByText(item.content);
    expect(read.mock.calls[1][0]).toMatchObject({ text: 'Hola', authorId });
  });
  it('opens a focus-contained dialog, reads full results, and dismisses with Escape', async () => {
    open();
    expect(
      screen.getByRole('dialog', { name: 'Buscar mensajes' }),
    ).toBeVisible();
    expect(
      screen.getByRole('heading', { name: 'Buscar mensajes' }),
    ).toHaveFocus();
    text(' Hola ');
    search();
    expect(await screen.findByText(item.content)).toBeVisible();
    expect(screen.getByText(/#general/)).toBeVisible();
    fireEvent(
      screen.getByRole('dialog'),
      new Event('cancel', { bubbles: true, cancelable: true }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('supports author-only UUID searches and combined filters', async () => {
    const { read } = open();
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Ingresar UUID de autor' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'UUID del autor' }), {
      target: { value: authorId },
    });
    search();
    await screen.findByText(item.content);
    expect(read.mock.calls[0][0].authorId).toBe(authorId);
    expect(read.mock.calls[0][0].text).toBeUndefined();
    text('Hola');
    search();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1][0]).toMatchObject({ authorId, text: 'Hola' });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar autor' }));
    expect(screen.queryByText(item.content)).not.toBeInTheDocument();
  });
  it('selects a loaded member by name but sends the account UUID', async () => {
    const api = memberAdapter();
    vi.mocked(api.listMembers).mockResolvedValue({
      ...memberPage,
      members: [
        {
          membershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          userId: authorId,
        },
      ],
    });
    const read = reader();
    render(
      <MessageSearchEntry
        server={searchServer}
        reader={read}
        membersAdapter={api}
        namesReader={async () => new Map([[authorId, 'Ariel']])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Buscar mensajes' }));
    const combo = screen.getByRole('combobox', { name: 'Autor' });
    await waitFor(() => expect(api.listMembers).toHaveBeenCalled());
    fireEvent.change(combo, { target: { value: 'Ariel' } });
    fireEvent.click(await screen.findByRole('option', { name: /Ariel/ }));
    search();
    await screen.findByText(item.content);
    expect(read.mock.calls[0][0].authorId).toBe(authorId);
  });
  it('distinguishes loading, empty and retryable failure', async () => {
    const pending = deferred<{ items: []; nextCursor: null }>();
    const read = reader()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new MessageSearchError('unavailable'))
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    open(read);
    text('Hola');
    search();
    expect(screen.getByRole('status')).toHaveTextContent('Buscando');
    await act(async () => pending.resolve({ items: [], nextCursor: null }));
    expect(screen.getByRole('status')).toHaveTextContent('No hay mensajes');
    search();
    await screen.findByRole('alert');
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar búsqueda' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
  });
  it('paginates and refreshes without treating the number loaded as a total', async () => {
    const read = reader()
      .mockResolvedValueOnce({ items: [item], nextCursor: 'opaque' })
      .mockResolvedValueOnce({
        items: [
          {
            ...item,
            id: '00000000-0000-4000-8000-000000000001',
            content: 'Mensaje anterior',
          },
        ],
        nextCursor: null,
      });
    open(read);
    text('Hola');
    search();
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar más' }));
    await screen.findByText('Mensaje anterior');
    expect(screen.getByText(item.content)).toBeVisible();
    expect(read.mock.calls[1][0].cursor).toBe('opaque');
    fireEvent.click(
      screen.getByRole('button', { name: 'Actualizar resultados' }),
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(read.mock.calls[2][0].cursor).toBeUndefined();
  });
  it.each(['forbidden', 'session_expired'] as const)(
    'clears previous results on %s',
    async (code) => {
      const read = reader()
        .mockResolvedValueOnce({ items: [item], nextCursor: 'opaque' })
        .mockRejectedValueOnce(new MessageSearchError(code));
      open(read);
      text('Hola');
      search();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Cargar más' }),
      );
      await screen.findByRole('alert');
      expect(screen.queryByText(item.content)).not.toBeInTheDocument();
      expect(
        screen.queryByText('No hay mensajes que coincidan.'),
      ).not.toBeInTheDocument();
    },
  );
  it('cancels on close and ignores late results after reopening', async () => {
    const pending = deferred<{
      items: readonly (typeof item)[];
      nextCursor: null;
    }>();
    const read = reader().mockReturnValueOnce(pending.promise);
    open(read);
    text('Hola');
    search();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar búsqueda' }));
    expect(read.mock.calls[0][0].signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Buscar mensajes' }));
    await act(async () => pending.resolve({ items: [item], nextCursor: null }));
    expect(screen.queryByText(item.content)).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Texto' })).toHaveValue('');
  });
});
