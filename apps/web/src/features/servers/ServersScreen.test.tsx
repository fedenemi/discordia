import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  ServerError,
  mockServersAdapter,
  type ServersAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServersScreen } from './ServersScreen';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const serverDetail = {
  id: 'server-1',
  name: 'La Taberna',
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' as const },
    { id: 'voice-1', name: 'general-voice', kind: 'voice' as const },
  ],
};
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home');
});
afterEach(cleanup);
function show(
  adapter: ServersAdapter = mockServersAdapter,
  unreadAdapter?: UnreadAdapter,
) {
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      adapter={adapter}
      unreadAdapter={unreadAdapter}
    />,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('Server UI journey', () => {
  it('creates from an empty list, opens default channels and navigates back', async () => {
    show();
    expect(screen.getByRole('status')).toBeInTheDocument();
    await screen.findByText('Tu comunidad empieza acá');
    click('Crear mi primer servidor');
    click('Crear servidor');
    expect(
      screen.getByText('Ingresá un nombre para el servidor.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled();
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen.getByRole('heading', { name: 'Canales de texto' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Canales de voz' }),
    ).toBeInTheDocument();
    expect(screen.getByText('general')).toBeInTheDocument();
    expect(screen.getByText('general-voice')).toBeInTheDocument();
    click('← Mis servidores');
    click(
      await screen
        .findByRole('button', { name: 'Abrir La Taberna' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    window.history.replaceState(null, '', '/home');
    fireEvent.popState(window);
    await screen.findByRole('heading', { name: 'Mis servidores' });
  });
  it('allows canceling creation without adding a server', async () => {
    show();
    click('＋ Crear servidor');
    click('Cancelar');
    await screen.findByText('Tu comunidad empieza acá');
    click('＋ Crear servidor');
    click('← Mis servidores');
    await screen.findByRole('heading', { name: 'Mis servidores' });
  });
  it('retains the name after a failed create and allows a successful retry', async () => {
    const adapter = {
      ...mockServersAdapter,
      create: vi
        .fn()
        .mockRejectedValueOnce(new ServerError('No se pudo crear.'))
        .mockImplementation(mockServersAdapter.create),
    };
    show(adapter);
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'Comunidad' },
    });
    click('Crear servidor');
    await screen.findByText('No se pudo crear.');
    expect(screen.getByLabelText('Nombre del servidor')).toHaveValue(
      'Comunidad',
    );
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'Comunidad' });
  });
  it('handles list and missing-server failures with retry and back navigation', async () => {
    const adapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockRejectedValueOnce(new Error('private'))
        .mockImplementation(mockServersAdapter.list),
    };
    show(adapter);
    click(
      await screen
        .findByRole('button', { name: 'Reintentar' })
        .then((button) => button.textContent!),
    );
    await screen.findByText('Tu comunidad empieza acá');
    window.history.pushState(null, '', '/home#server/missing');
    fireEvent.popState(window);
    await screen.findByText('Este servidor no está disponible.');
    click('← Mis servidores');
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Mis servidores' }),
      ).toBeInTheDocument(),
    );
  });
  it('shows a next-page control until all member servers are loaded', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValueOnce({
          servers: [{ id: 'server-1', name: 'La Taberna' }],
          nextCursor: 'cursor-1',
        })
        .mockResolvedValueOnce({
          servers: [{ id: 'server-2', name: 'Otra comunidad' }],
          nextCursor: null,
        }),
    };
    show(adapter);
    await screen.findByRole('button', { name: 'Abrir La Taberna' });
    click('Cargar más servidores');
    await screen.findByRole('button', { name: 'Abrir Otra comunidad' });
    expect(
      screen.queryByRole('button', { name: 'Cargar más servidores' }),
    ).toBeNull();
  });
  it('creates text or voice channels and refreshes the visible list', async () => {
    show();
    await screen.findByText('Tu comunidad empieza acá');
    click('＋ Crear servidor');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });

    click('＋ Crear canal');
    click('Crear canal');
    expect(
      screen.getByText('Ingresá un nombre para el canal.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre del canal'), {
      target: { value: ' Noticias ' },
    });
    fireEvent.change(screen.getByLabelText('Tipo de canal'), {
      target: { value: 'voice' },
    });
    fireEvent.change(screen.getByLabelText('Tema (opcional)'), {
      target: { value: ' Novedades de la comunidad ' },
    });
    click('Crear canal');
    expect(
      screen.getByRole('button', { name: 'Creando canal…' }),
    ).toBeDisabled();
    expect(
      await screen.findByText('Canal noticias creado.'),
    ).toBeInTheDocument();
    expect(await screen.findByText('noticias')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Canales de voz' }),
    ).toBeInTheDocument();
  });
  it('retains channel input after a safe remote failure and allows canceling', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(serverDetail),
      createChannel: vi
        .fn()
        .mockRejectedValue(
          new ServerError('Ya existe un canal con ese nombre.'),
        ),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('＋ Crear canal');
    fireEvent.change(screen.getByLabelText('Nombre del canal'), {
      target: { value: 'noticias' },
    });
    click('Crear canal');
    expect(
      await screen.findByText('Ya existe un canal con ese nombre.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre del canal')).toHaveValue('noticias');
    click('Cancelar');
    expect(
      screen.queryByRole('heading', { name: 'Crear un canal' }),
    ).toBeNull();
  });

  it('shows aggregate server and channel unread indicators', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: serverDetail.id, name: serverDetail.name }],
        nextCursor: null,
      }),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async (id) => ({
        serverId: id,
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      })),
    };
    show(adapter, unreadAdapter);
    expect(await screen.findByText('Actividad sin leer')).toBeInTheDocument();
    click('Abrir La Taberna');
    expect(await screen.findByText('Sin leer')).toBeInTheDocument();
    expect(screen.getAllByText('Actividad sin leer')).toHaveLength(1);
    expect(unreadAdapter.readServer).toHaveBeenCalledWith(
      serverDetail.id,
      expect.any(AbortSignal),
    );
  });

  it('updates indicators while the server list remains open', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: serverDetail.id, name: serverDetail.name }],
        nextCursor: null,
      }),
    };
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: false,
        unreadChannelIds: [],
      })
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      });
    show(adapter, { readServer });
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Actualizar indicadores' }),
      ).toBeEnabled(),
    );
    click('Actualizar indicadores');
    expect(await screen.findByText('Actividad sin leer')).toBeInTheDocument();
    expect(readServer).toHaveBeenCalledTimes(2);
  });

  it('keeps server navigation available when unread state fails and retries', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: serverDetail.id, name: serverDetail.name }],
        nextCursor: null,
      }),
    };
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValue({
        serverId: serverDetail.id,
        hasUnread: false,
        unreadChannelIds: [],
      });
    show(adapter, { readServer });
    expect(
      await screen.findByText('No pudimos consultar la actividad sin leer.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Abrir La Taberna' }),
    ).toBeEnabled();
    click('Reintentar indicadores');
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByText('No pudimos consultar la actividad sin leer.'),
      ).toBeNull(),
    );
  });
});
