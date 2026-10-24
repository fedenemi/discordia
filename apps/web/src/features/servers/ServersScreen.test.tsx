import { ToastProvider } from '../../components/ui/ActionToast';
import {
  expandServerRail,
  openServerManagement,
} from '../../test/serverManagement';
import { testRolesAdapter } from '../../test/rolesAdapter';
import {
  cleanup,
  act,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  setActiveSession,
  NotificationSessionProvider,
  UnreadError,
  ServerError,
  ChannelMessagesError,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type ServerDetail,
  type ServersAdapter,
  type UnreadAdapter,
  type UnreadLiveAdapter,
} from '@discordia/shared';
import {
  liveHarness,
  session,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { ServersScreen } from './ServersScreen';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const serverDetail: ServerDetail = {
  id: '10000000-0000-4000-8000-000000000001',
  name: 'La Taberna',
  ownerMembershipId: '12000000-0000-4000-8000-000000000001',
  orderVersion: '1',
  canDeleteChannels: true,
  categories: [],
  channels: [
    {
      id: '11000000-0000-4000-8000-000000000001',
      name: 'general',
      kind: 'text' as const,
      position: 0,
      version: 1,
    },
    {
      id: '11000000-0000-4000-8000-000000000003',
      name: 'general-voice',
      kind: 'voice' as const,
      position: 1,
      version: 1,
    },
  ],
};
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function waitForScopes(
  live: ReturnType<typeof liveHarness>,
  ids: string[],
) {
  await waitFor(() => {
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    expect(live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
      expect.arrayContaining(ids),
      expect.any(String),
    );
  });
}
function show(
  adapter: ServersAdapter = mockServersAdapter,
  messagesAdapter: ChannelMessagesWithHistoryAdapter = mockChannelMessagesAdapter,
  unreadAdapter?: UnreadAdapter,
  liveAdapter?: UnreadLiveAdapter,
) {
  const content = (
    <ServersScreen
      rolesAdapter={testRolesAdapter}
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      adapter={adapter}
      unreadAdapter={unreadAdapter}
      messagesAdapter={messagesAdapter}
    />
  );
  render(
    liveAdapter && unreadAdapter ? (
      <NotificationSessionProvider
        adapter={unreadAdapter}
        liveAdapter={liveAdapter}
      >
        {content}
      </NotificationSessionProvider>
    ) : (
      content
    ),
  );
}
function click(name: string) {
  if (document.querySelector('dialog[data-state="closed"]'))
    fireEvent.transitionEnd(
      document.querySelector('dialog[data-state="closed"]')!,
      { propertyName: 'opacity' },
    );
  if (
    name === 'Crear servidor desde la barra lateral' &&
    document.querySelector('dialog[data-state="closed"]')
  )
    fireEvent.transitionEnd(
      document.querySelector('dialog[data-state="closed"]')!,
      { propertyName: 'opacity' },
    );
  if (name === '＋ Crear canal') name = 'Crear canal en General';
  if (name === '＋ Crear categoría') name = 'Crear sección';
  if (name === '← Volver') name = 'Cerrar creación de servidor';
  if (name === 'Elegir imagen') {
    fireEvent.click(
      screen.getByRole('button', {
        name: /^(Elegir|Cambiar) imagen del servidor/,
      }),
    );
    return;
  }
  if (name === 'Cambiar servidor' && !screen.queryByRole('button', { name })) {
    expandServerRail();
    return;
  }
  if (name.startsWith('← ')) {
    window.history.replaceState(
      null,
      '',
      '/home' + window.location.hash.replace(/\/channel\/.+$/, ''),
    );
    fireEvent.popState(window);
    return;
  }
  fireEvent.click(
    screen.getByRole('button', {
      name: name.startsWith('Ir a ')
        ? new RegExp(`^${name}(?:, mensajes sin leer)?$`)
        : name,
    }),
  );
}

describe('Optional Web server icon (DIS-265)', () => {
  function service() {
    return {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
      create: vi.fn().mockResolvedValue(serverDetail),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
  }

  function picker() {
    const button = screen.getByRole('button', {
      name: /^(Elegir|Cambiar) imagen del servidor/,
    });
    const input = button
      .closest('form')
      ?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('The image action must own a file input');
    return input;
  }

  function select(file?: File) {
    click('Elegir imagen');
    fireEvent.change(picker(), { target: { files: file ? [file] : [] } });
  }

  it('previews, replaces, preserves on cancel, removes and releases owned URLs', async () => {
    const create = vi
      .fn()
      .mockReturnValueOnce('blob:first')
      .mockReturnValueOnce('blob:second');
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    const adapter = service();
    show(adapter);
    click('Crear servidor desde la barra lateral');
    expect(picker().type).toBe('file');
    select(new File(['first'], 'first.png', { type: 'image/png' }));
    expect(document.querySelector('img[src="blob:first"]')).not.toBeNull();
    select();
    expect(document.querySelector('img[src="blob:first"]')).not.toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    select(new File(['second'], 'second.webp', { type: 'image/webp' }));
    expect(revoke).toHaveBeenCalledWith('blob:first');
    expect(document.querySelector('img[src="blob:second"]')).not.toBeNull();
    click('Quitar imagen');
    expect(revoke).toHaveBeenCalledWith('blob:second');
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    expect(adapter.create).not.toHaveBeenCalled();
  });

  it('releases a selected preview when leaving the creation form', async () => {
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:owned');
        static revokeObjectURL = revoke;
      },
    );
    show(service());
    click('Crear servidor desde la barra lateral');
    select(new File(['fixture'], 'icon.png', { type: 'image/png' }));
    click('Cancelar');
    await waitFor(() =>
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:owned'),
    );
  });

  it('creates with initials when the image is omitted or removed', async () => {
    const adapter = service();
    show(adapter);
    click('Crear servidor desde la barra lateral');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    expect(
      screen.getByRole('dialog').querySelector('.server-initials'),
    ).toBeInTheDocument();
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(adapter.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'La Taberna' }),
    );
    expect(adapter.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it.each([
    new File(['fixture'], 'icon.gif', { type: 'image/gif' }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', {
      type: 'image/png',
    }),
  ])(
    'shows safe feedback for an unsupported or oversized selection',
    async (file) => {
      vi.stubGlobal(
        'URL',
        class extends URL {
          static createObjectURL = vi.fn().mockReturnValue('blob:corrected');
          static revokeObjectURL = vi.fn();
        },
      );
      const adapter = service();
      show(adapter);
      click('Crear servidor desde la barra lateral');
      select(file);
      fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
        target: { value: 'La Taberna' },
      });
      click('Crear servidor');
      expect(
        screen.getAllByRole('alert').some((node) => Boolean(node.textContent)),
      ).toBe(true);
      expect(adapter.create).not.toHaveBeenCalled();

      select(new File(['fixture'], 'corrected.png', { type: 'image/png' }));
      click('Crear servidor');
      await screen.findByRole('heading', { name: 'La Taberna' });
      expect(adapter.create).toHaveBeenCalledOnce();
      expect(adapter.create.mock.calls[0][0].icon).toMatchObject({
        fileName: 'corrected.png',
        mimeType: 'image/png',
      });
    },
  );

  it('allows an iconless creation after explicitly removing a rejected selection', async () => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:selected');
        static revokeObjectURL = vi.fn();
      },
    );
    const adapter = service();
    show(adapter);
    click('Crear servidor desde la barra lateral');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    select(new File(['fixture'], 'original.png', { type: 'image/png' }));
    select(new File(['fixture'], 'rejected.gif', { type: 'image/gif' }));
    click('Crear servidor');
    expect(adapter.create).not.toHaveBeenCalled();
    click('Descartar selección');
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(adapter.create).toHaveBeenCalledOnce();
    expect(adapter.create.mock.calls[0][0].icon).toBeUndefined();
  });

  it('keeps the preview and safe feedback after upload failure without navigating', async () => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn().mockReturnValue('blob:retry');
        static revokeObjectURL = vi.fn();
      },
    );
    const adapter = service();
    adapter.create.mockRejectedValueOnce(new Error('private-provider-secret'));
    show(adapter);
    click('Crear servidor desde la barra lateral');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    select(new File(['fixture'], 'icon.png', { type: 'image/png' }));
    click('Crear servidor');
    await screen.findByText(/No pudimos/);
    expect(
      screen.queryByText('private-provider-secret'),
    ).not.toBeInTheDocument();
    expect(document.querySelector('img[src="blob:retry"]')).not.toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Crear servidor' }),
    ).toBeInTheDocument();
  });

  it('renders stored icons in list and detail and falls back to initials on image failure', async () => {
    const iconUrl = 'https://images.example.test/server.png';
    const adapter = service();
    adapter.list.mockResolvedValue({
      servers: [{ ...serverDetail, iconUrl }],
      nextCursor: null,
    });
    adapter.open.mockResolvedValue({ ...serverDetail, iconUrl });
    show(adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    const cardImage = screen
      .getByRole('complementary')
      .querySelector(`img[src="${iconUrl}"]`);
    expect(cardImage).not.toBeNull();
    fireEvent.error(cardImage!);
    expect(
      screen.getByRole('complementary').querySelector('.server-initials'),
    ).toBeInTheDocument();
    click('Ir a La Taberna');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen
        .getByRole('button', { name: /Ir a La Taberna/ })
        .querySelector('.server-initials'),
    ).not.toBeNull();
  });
});

describe('Server UI journey', () => {
  it('updates an unchanged list automatically for a nonselected server (T5 / AC2,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [
          serverDetail,
          {
            id: '10000000-0000-4000-8000-000000000002',
            name: 'Otra comunidad',
            ownerMembershipId: '12000000-0000-4000-8000-000000000002',
          },
        ],
        nextCursor: null,
      }),
    };
    let unread = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) => ({
      serverId: id,
      hasUnread: id === '10000000-0000-4000-8000-000000000002' && unread,
      unreadChannelIds:
        id === '10000000-0000-4000-8000-000000000002' && unread
          ? ['11000000-0000-4000-8000-000000000002']
          : [],
    }));
    show(adapter, undefined, { readServer }, live.adapter);
    await screen.findByRole('button', { name: 'Ir a Otra comunidad' });
    await waitForScopes(live, [
      serverDetail.id,
      '10000000-0000-4000-8000-000000000002',
    ]);
    expect(readServer).not.toHaveBeenCalled();
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(2));
    unread = true;
    await act(async () =>
      live.invalidate('1', '10000000-0000-4000-8000-000000000002'),
    );
    expect(
      await screen.findByRole('button', {
        name: /^Ir a .*, mensajes sin leer$/,
      }),
    ).toBeInTheDocument();
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(adapter.list).toHaveBeenCalledTimes(1);
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
  });

  it('keeps the feed through conversation navigation and updates a nonselected text channel (T5 / AC2,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const detail = {
      ...serverDetail,
      channels: [
        ...serverDetail.channels,
        {
          id: '11000000-0000-4000-8000-000000000002',
          name: 'noticias',
          kind: 'text' as const,
          position: 2,
          version: 1,
        },
      ],
    };
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({ servers: [detail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(detail),
    };
    let unread = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) => ({
      serverId: id,
      hasUnread: unread,
      unreadChannelIds: unread
        ? [
            '11000000-0000-4000-8000-000000000002',
            '11000000-0000-4000-8000-000000000003',
          ]
        : [],
    }));
    show(adapter, undefined, { readServer }, live.adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    await waitForScopes(live, [serverDetail.id]);
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(1));
    click('Ir a La Taberna');
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('Abrir canal general');
    await screen.findByRole('heading', { name: '# general' });
    expect(
      screen.getByRole('button', { name: 'Abrir canal general' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByRole('button', { name: 'Abrir canal noticias' }),
    ).toBeEnabled();
    expect(adapter.open).toHaveBeenCalledTimes(1);
    unread = true;
    await act(async () => live.invalidate('1', serverDetail.id));
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(2));
    click('← La Taberna');
    expect(
      await screen.findByRole('button', {
        name: 'Abrir canal noticias, sin leer',
      }),
    ).toBeEnabled();
    expect(screen.getAllByText('Sin leer')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Abrir canal de voz general-voice' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('button', { name: /^Ir a .*, mensajes sin leer$/ }),
    ).toBeInTheDocument();
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
    expect(live.attempts[0].connection.close).not.toHaveBeenCalled();
  });

  it('adds live scopes from pagination without evicting the first loaded page (T5 / AC1,3)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValueOnce({
          servers: [serverDetail],
          nextCursor: 'page-2',
        })
        .mockResolvedValueOnce({
          servers: [
            {
              id: '10000000-0000-4000-8000-000000000002',
              name: 'Otra comunidad',
              ownerMembershipId: '12000000-0000-4000-8000-000000000002',
            },
          ],
          nextCursor: null,
        }),
    };
    let firstUnread = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) => ({
      serverId: id,
      hasUnread: id === serverDetail.id && firstUnread,
      unreadChannelIds:
        id === serverDetail.id && firstUnread
          ? ['11000000-0000-4000-8000-000000000001']
          : [],
    }));
    show(adapter, undefined, { readServer }, live.adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    await waitForScopes(live, [serverDetail.id]);
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    click('Cargar más servidores en la barra lateral');
    await screen.findByRole('button', { name: 'Ir a Otra comunidad' });
    await waitForScopes(live, [
      serverDetail.id,
      '10000000-0000-4000-8000-000000000002',
    ]);
    await act(async () => live.ready());
    firstUnread = true;
    await act(async () => live.invalidate('1', serverDetail.id));
    expect(
      await screen.findByRole('button', {
        name: /^Ir a .*, mensajes sin leer$/,
      }),
    ).toBeInTheDocument();
    expect(live.adapter.connect).toHaveBeenCalledTimes(1);
  });

  it('retains stale badges with accessible feedback, then hides revoked badges without blocking navigation (T5 / AC5,6)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: true,
        unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
      })
      .mockRejectedValue(new UnreadError('service_unavailable'));
    show(adapter, undefined, { readServer }, live.adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    await waitForScopes(live, [serverDetail.id]);
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await screen.findByRole('button', { name: /^Ir a .*, mensajes sin leer$/ });
    click('Expandir barra lateral');
    await act(async () => live.recover('1'));
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('status')
          .some((node) => /desactualiz|recuper/i.test(node.textContent ?? '')),
      ).toBe(true),
    );
    expect(
      screen.getByRole('button', { name: /^Ir a .*, mensajes sin leer$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Ir a La Taberna/ }),
    ).toBeEnabled();
    await act(async () =>
      live.emit({
        type: 'notification.scope_revoked.v1',
        subscription_id: '30000000-0000-4000-8000-000000000001',
        server_id: serverDetail.id,
        delivery_seq: '2',
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /^Ir a .*, mensajes sin leer$/ }),
      ).toBeNull(),
    );
    click('Ir a La Taberna');
    expect(
      await screen.findByRole('heading', { name: 'La Taberna' }),
    ).toBeInTheDocument();
  });

  it('reconciles a partial mark-all error and a later arrival through the live owner (T5 / AC3,6)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
    };
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: true,
        unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
      })
      .mockResolvedValueOnce({
        serverId: serverDetail.id,
        hasUnread: false,
        unreadChannelIds: [],
      })
      .mockResolvedValue({
        serverId: serverDetail.id,
        hasUnread: true,
        unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
      });
    const markAll = vi.fn(async () => {
      throw new UnreadError('service_unavailable');
    });
    show(adapter, undefined, { readServer, markAll }, live.adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    await waitForScopes(live, [serverDetail.id]);
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await screen.findByRole('button', { name: /^Ir a .*, mensajes sin leer$/ });
    click('Expandir barra lateral');
    click('Marcar todo como leído');
    await screen.findByText(/No pudimos terminar de marcar todo/);
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /^Ir a .*, mensajes sin leer$/ }),
      ).toBeNull(),
    );
    await act(async () => live.invalidate('1', serverDetail.id));
    expect(
      await screen.findByRole('button', {
        name: /^Ir a .*, mensajes sin leer$/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No pudimos terminar de marcar todo/),
    ).toBeInTheDocument();
  });
  it('creates from an empty list, opens default channels and navigates back', async () => {
    show();
    expect(
      within(screen.getByRole('complementary')).getByRole('status'),
    ).toBeInTheDocument();
    await screen.findByText('Empezá a conversar');
    click('Crear servidor desde la barra lateral');
    expect(
      screen.getByRole('button', { name: 'Crear servidor' }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled();
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen.getByRole('heading', { name: 'General' }),
    ).toBeInTheDocument();
    expect(screen.getByText('general')).toBeInTheDocument();
    expect(screen.getByText('general-voice')).toBeInTheDocument();
    click('Cambiar servidor');
    click(
      await screen
        .findByRole('button', {
          name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
        })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    window.history.replaceState(null, '', '/home');
    fireEvent.popState(window);
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(screen.queryByText('Empezá a conversar')).toBeNull();
    click('Crear servidor desde la barra lateral');
    click('Cancelar');
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(screen.queryByText('Empezá a conversar')).toBeNull();
  });
  it('allows canceling creation without adding a server', async () => {
    show();
    click('Crear servidor desde la barra lateral');
    click('Cancelar');
    await screen.findByText('Empezá a conversar');
    click('Crear servidor desde la barra lateral');
    click('← Volver');
    await screen.findByRole('heading', { name: 'Empezá a conversar' });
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
    click('Crear servidor desde la barra lateral');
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
        .findByRole('button', { name: 'Reintentar cargar servidores' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByText('Empezá a conversar');
    window.history.pushState(null, '', '/home#server/missing');
    fireEvent.popState(window);
    await screen.findByText('Este servidor no está disponible.');
    click('Cambiar servidor');
    expect(
      screen.getByRole('button', { name: 'Contraer barra lateral' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Empezá a conversar')).toBeNull();
  });
  it('opens a text channel, validates the composer and sends one message', async () => {
    show();
    await screen.findByText('Empezá a conversar');
    click('Crear servidor desde la barra lateral');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'Comunidad' },
    });
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'Comunidad' });
    click('Abrir canal general');
    await screen.findByRole('heading', { name: '# general' });
    await screen.findByText('Conectado');
    expect(
      screen.getByRole('button', { name: 'Enviar mensaje' }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'Hola desde Web' },
    });
    click('Enviar mensaje');
    expect(
      screen.getByRole('button', { name: 'Enviando mensaje' }),
    ).toBeDisabled();
    expect(await screen.findByText('Hola desde Web')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('Mensaje para #general')).toHaveValue(''),
    );
    expect(screen.getAllByText('Hola desde Web')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Abrir canal general' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('opens voice as an explicit action from the existing channel navigation', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    show(adapter);
    click(
      await screen
        .findByRole('button', {
          name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
        })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    click('Abrir canal de voz general-voice');
    expect(
      await screen.findByRole('heading', { name: 'general-voice', level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Unirme a voz' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Abrir canal de voz general-voice' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the draft when the channel denies sending', async () => {
    const server: ServerDetail = {
      id: '10000000-0000-4000-8000-000000000001',
      name: 'Servidor',
      ownerMembershipId: '12000000-0000-4000-8000-000000000001',
      orderVersion: '1',
      categories: [],
      channels: [
        {
          id: '11000000-0000-4000-8000-000000000001',
          name: 'general',
          kind: 'text' as const,
          position: 0,
          version: 1,
        },
      ],
    };
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({
        servers: [server],
        nextCursor: null,
      }),
      open: vi.fn().mockResolvedValue(server),
      create: vi.fn(),
      createCategory: vi.fn(),
      createChannel: vi.fn(),
      updateChannel: vi.fn(),
      moveChannel: vi.fn(),
      reorderNavigation: vi.fn(),
      deleteChannel: vi.fn().mockResolvedValue(undefined),
    };
    const messagesAdapter: ChannelMessagesWithHistoryAdapter = {
      loadHistory: async () => ({ messages: [] }),
      async connect(_context, listener) {
        listener.onStatus('connected');
        return {
          close: vi.fn(),
          send: vi
            .fn()
            .mockRejectedValue(
              new ChannelMessagesError(
                'No tenés permiso para escribir acá.',
                'forbidden',
              ),
            ),
        };
      },
    };
    show(serversAdapter, messagesAdapter);
    click(
      await screen
        .findByRole('button', { name: 'Ir a Servidor' })
        .then((button) => button.getAttribute('aria-label')!),
    );
    await screen.findByRole('heading', { name: 'Servidor' });
    click('Abrir canal general');
    await screen.findByText('Conectado');
    fireEvent.change(screen.getByLabelText('Mensaje para #general'), {
      target: { value: 'No borrar' },
    });
    click('Enviar mensaje');
    expect(
      await screen.findByText('No tenés permiso para usar este canal.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Mensaje para #general')).toHaveValue(
      'No borrar',
    );
  });

  it('shows a next-page control until all member servers are loaded', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValueOnce({
          servers: [
            {
              id: '10000000-0000-4000-8000-000000000001',
              name: 'La Taberna',
              ownerMembershipId: '12000000-0000-4000-8000-000000000001',
            },
          ],
          nextCursor: 'cursor-1',
        })
        .mockResolvedValueOnce({
          servers: [
            {
              id: '10000000-0000-4000-8000-000000000002',
              name: 'Otra comunidad',
              ownerMembershipId: '12000000-0000-4000-8000-000000000002',
            },
          ],
          nextCursor: null,
        }),
    };
    show(adapter);
    await screen.findByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    });
    click('Cargar más servidores en la barra lateral');
    await screen.findByRole('button', { name: 'Ir a Otra comunidad' });
    expect(
      screen.queryByRole('button', {
        name: 'Cargar más servidores en la barra lateral',
      }),
    ).toBeNull();
  });
  it('creates text or voice channels and refreshes the visible list', async () => {
    show();
    await screen.findByText('Empezá a conversar');
    click('Crear servidor desde la barra lateral');
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'La Taberna' },
    });
    click('Crear servidor');
    await screen.findByRole('heading', { name: 'La Taberna' });

    openServerManagement('Canales');

    click('＋ Crear canal');
    click('Crear canal');
    expect(
      screen.getByText('Ingresá un nombre para el canal.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre', { selector: 'input' }), {
      target: { value: ' Noticias ' },
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Canal de voz' }));
    fireEvent.change(screen.getByLabelText('Tema (opcional)'), {
      target: { value: ' Novedades de la comunidad ' },
    });
    click('Crear canal');
    expect(
      screen.getByRole('button', { name: 'Creando canal…' }),
    ).toBeDisabled();
    expect(
      await screen.findByText('Canal noticias creado.', {}, { timeout: 6000 }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', {
        name: 'Abrir canal de voz noticias',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'General' }),
    ).toBeInTheDocument();
  }, 10000);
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
    window.history.replaceState(
      null,
      '',
      '/home#server/10000000-0000-4000-8000-000000000001',
    );
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('＋ Crear canal');
    fireEvent.change(screen.getByLabelText('Nombre', { selector: 'input' }), {
      target: { value: 'noticias' },
    });
    click('Crear canal');
    expect(
      await screen.findByText('Ya existe un canal con ese nombre.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre', { selector: 'input' })).toHaveValue(
      'noticias',
    );
    click('Cancelar');
    expect(screen.queryByRole('heading', { name: 'Nuevo canal' })).toBeNull();
  });
  it('shows aggregate server and channel unread indicators', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [
          {
            id: serverDetail.id,
            name: serverDetail.name,
            ownerMembershipId: serverDetail.ownerMembershipId,
          },
        ],
        nextCursor: null,
      }),
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn(async (id) => ({
        serverId: id,
        hasUnread: true,
        unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
      })),
    };
    show(adapter, undefined, unreadAdapter);
    expect(
      await screen.findByRole('button', {
        name: /^Ir a .*, mensajes sin leer$/,
      }),
    ).toBeInTheDocument();
    click('Ir a La Taberna');
    expect(await screen.findByText('Sin leer')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: /Ir a La Taberna, mensajes sin leer/,
      }),
    ).toBeInTheDocument();
    expect(unreadAdapter.readServer).toHaveBeenCalledWith(
      serverDetail.id,
      expect.any(AbortSignal),
    );
  });

  it('updates indicators from backend events without manual polling', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [
          {
            id: serverDetail.id,
            name: serverDetail.name,
            ownerMembershipId: serverDetail.ownerMembershipId,
          },
        ],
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
        unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
      });
    setActiveSession(session);
    const live = liveHarness();
    show(adapter, undefined, { readServer }, live.adapter);
    await waitForScopes(live, [serverDetail.id]);
    await act(async () => {
      live.ready();
      live.heartbeat();
    });
    await waitFor(() => expect(readServer).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByRole('button', { name: /Actualizar indicadores/ }),
    ).toBeNull();
    await act(async () => live.invalidate('1', serverDetail.id));
    expect(
      await screen.findByRole('button', {
        name: /^Ir a .*, mensajes sin leer$/,
      }),
    ).toBeInTheDocument();
    expect(readServer).toHaveBeenCalledTimes(2);
  });

  it('keeps server navigation available when unread state fails without manual reads', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [
          {
            id: serverDetail.id,
            name: serverDetail.name,
            ownerMembershipId: serverDetail.ownerMembershipId,
          },
        ],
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
    show(adapter, undefined, { readServer });
    click('Expandir barra lateral');
    expect(
      await screen.findByText(/No pudimos consultar la actividad sin leer/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
      }),
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: /Reintentar indicadores/ }),
    ).toBeNull();
    expect(readServer).toHaveBeenCalledTimes(1);
  });

  it('shows deletion only when Servers grants the current capability', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockResolvedValue({ ...serverDetail, canDeleteChannels: false }),
    };
    window.history.replaceState(
      null,
      '',
      '/home#server/10000000-0000-4000-8000-000000000001',
    );
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(
      screen.getByRole('heading', { name: 'General' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: '＋ Crear categoría' }),
    ).toBeNull();
    expect(screen.queryByLabelText('Categoría de general')).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: 'Mover canal general hacia abajo',
      }),
    ).toBeNull();
  });

  it('renders General first and preserves category and channel order from Servers', async () => {
    const ordered = {
      ...serverDetail,
      categories: [
        { id: 'category-2', name: 'Proyectos', position: 0 },
        { id: 'category-1', name: 'Equipo', position: 1 },
      ],
      channels: [
        {
          id: 'general-voice',
          name: 'Sala general',
          kind: 'voice' as const,
          position: 0,
          version: 1,
        },
        {
          id: 'project-2',
          name: 'Entrega',
          kind: 'text' as const,
          categoryId: 'category-2',
          position: 0,
          version: 2,
        },
        {
          id: 'project-1',
          name: 'Diseño',
          kind: 'voice' as const,
          categoryId: 'category-2',
          position: 1,
          version: 4,
        },
        {
          id: 'team-1',
          name: 'Coordinación',
          kind: 'text' as const,
          categoryId: 'category-1',
          position: 0,
          version: 3,
        },
      ],
    };
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(ordered),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });

    expect(
      within(screen.getByRole('complementary', { name: 'Canales' }))
        .getAllByRole('heading', { level: 2 })
        .map((node) => node.textContent?.replace(/^›/, '')),
    ).toEqual(['General', 'Proyectos', 'Equipo']);
    expect(
      screen
        .getAllByRole('button')
        .map((node) => node.getAttribute('aria-label'))
        .filter((label) => label?.startsWith('Abrir canal')),
    ).toEqual([
      'Abrir canal de voz Sala general',
      'Abrir canal Entrega',
      'Abrir canal de voz Diseño',
      'Abrir canal Coordinación',
    ]);
  });

  it('keeps the visible order until Servers acknowledges it and then reloads categories', async () => {
    let current: ServerDetail = {
      ...serverDetail,
      categories: [
        { id: 'category-1', name: 'Equipo', position: 0 },
        { id: 'category-2', name: 'Proyectos', position: 1 },
      ],
    };
    let acknowledge!: (
      result: Awaited<ReturnType<ServersAdapter['reorderNavigation']>>,
    ) => void;
    const reorderNavigation = vi
      .fn<ServersAdapter['reorderNavigation']>()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            acknowledge = resolve;
          }),
      );
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => current),
      reorderNavigation,
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');

    click('Mover categoría Equipo hacia abajo');
    expect(
      within(document.querySelector('.channel-board')!)
        .getAllByRole('heading', { level: 4 })
        .map((node) => node.textContent?.replace(/^›/, '')),
    ).toEqual(['General', 'Equipo', 'Proyectos']);
    expect(screen.getByText('Guardando el nuevo orden…')).toBeInTheDocument();
    expect(reorderNavigation).toHaveBeenCalledExactlyOnceWith(serverDetail.id, {
      resourceType: 'category',
      resourceId: 'category-1',
      position: 1,
      orderVersion: '1',
    });

    current = {
      ...current,
      orderVersion: '2',
      categories: [
        { id: 'category-2', name: 'Proyectos', position: 0 },
        { id: 'category-1', name: 'Equipo', position: 1 },
      ],
    };
    await act(async () =>
      acknowledge({
        resourceType: 'category',
        resourceId: 'category-1',
        categoryId: null,
        position: 1,
        orderVersion: '2',
      }),
    );
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
    expect(
      within(document.querySelector('.channel-board')!)
        .getAllByRole('heading', { level: 4 })
        .map((node) => node.textContent?.replace(/^›/, '')),
    ).toEqual(['General', 'Proyectos', 'Equipo']);
  });

  it('retains the rendered channel order and explains a rejected reorder', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(serverDetail),
      reorderNavigation: vi
        .fn<ServersAdapter['reorderNavigation']>()
        .mockRejectedValue(
          new ServerError(
            'El orden cambió en otro dispositivo. Actualizá la lista antes de intentar de nuevo.',
          ),
        ),
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('Mover canal general hacia abajo');
    expect(
      await screen.findByText(/El orden cambió en otro dispositivo/),
    ).toHaveAttribute('role', 'alert');
    expect(adapter.open).toHaveBeenCalledTimes(1);
    expect(
      within(document.querySelector('.channel-board')!)
        .getAllByRole('button')
        .map((node) => node.getAttribute('aria-label'))
        .filter((label) => label?.startsWith('Abrir canal')),
    ).toEqual(['Abrir canal general', 'Abrir canal de voz general-voice']);
  });

  it('retains category input after failure and refreshes after creation', async () => {
    let current = serverDetail;
    const createCategory = vi
      .fn<ServersAdapter['createCategory']>()
      .mockRejectedValueOnce(
        new ServerError('Ya existe una categoría con ese nombre.'),
      )
      .mockImplementation(async (_serverId, name) => {
        const category = { id: 'category-1', name: name.trim(), position: 0 };
        current = { ...current, categories: [category] };
        return category;
      });
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => current),
      createCategory,
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('＋ Crear categoría');
    click('Crear sección');
    expect(
      screen.getByText('Ingresá un nombre para la categoría.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre de la sección'), {
      target: { value: 'Equipo Creativo' },
    });
    click('Crear sección');
    expect(
      await screen.findByText('Ya existe una categoría con ese nombre.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre de la sección')).toHaveValue(
      'Equipo Creativo',
    );
    click('Crear sección');
    expect(
      await screen.findByText('Sección Equipo Creativo creada.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Equipo Creativo' }),
    ).toBeInTheDocument();
    expect(createCategory).toHaveBeenCalledTimes(2);
    expect(adapter.open).toHaveBeenCalledTimes(2);
  });

  it('moves a channel to a category and back to General using refreshed order revisions', async () => {
    const category = { id: 'category-1', name: 'Equipo', position: 0 };
    let current: ServerDetail = {
      ...serverDetail,
      categories: [category],
      channels: [{ ...serverDetail.channels[0], version: 1 }],
    };
    const reorderNavigation = vi
      .fn<ServersAdapter['reorderNavigation']>()
      .mockImplementation(async (_serverId, input) => {
        const previous = current.channels.find(
          (channel) => channel.id === input.resourceId,
        )!;
        if (input.resourceType !== 'channel') {
          throw new Error('Expected a channel ordering command');
        }
        const orderVersion = (BigInt(current.orderVersion) + 1n).toString();
        const moved = {
          id: previous.id,
          name: previous.name,
          kind: previous.kind,
          ...(previous.topic ? { topic: previous.topic } : {}),
          ...(input.categoryId ? { categoryId: input.categoryId } : {}),
          position: input.position,
          version: previous.version + 1,
        };
        current = { ...current, orderVersion, channels: [moved] };
        return {
          resourceType: 'channel',
          resourceId: moved.id,
          categoryId: input.categoryId,
          position: input.position,
          orderVersion,
        };
      });
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => current),
      reorderNavigation,
    };
    window.history.replaceState(null, '', '/home#server/server-1');
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });

    openServerManagement('Canales');
    const board = within(document.querySelector('.channel-board')!);
    click('Mover canal general');
    fireEvent.change(screen.getByLabelText('Categoría de general'), {
      target: { value: category.id },
    });
    await waitFor(() =>
      expect(reorderNavigation).toHaveBeenLastCalledWith(serverDetail.id, {
        resourceType: 'channel',
        resourceId: serverDetail.channels[0].id,
        categoryId: category.id,
        position: 0,
        orderVersion: '1',
      }),
    );
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
    expect(
      within(
        board.getByRole('heading', { name: category.name }).closest('section')!,
      ).getByText('general'),
    ).toBeInTheDocument();

    click('Mover canal general');
    fireEvent.change(screen.getByLabelText('Categoría de general'), {
      target: { value: '' },
    });
    await waitFor(() =>
      expect(reorderNavigation).toHaveBeenLastCalledWith(serverDetail.id, {
        resourceType: 'channel',
        resourceId: serverDetail.channels[0].id,
        categoryId: null,
        position: 0,
        orderVersion: '2',
      }),
    );
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(3));
    expect(
      within(
        board.getByRole('heading', { name: 'General' }).closest('section')!,
      ).getByRole('button', { name: 'Abrir canal general' }),
    ).toBeInTheDocument();
  });
  it('requires explicit confirmation and removes an accepted deletion from navigation', async () => {
    let channels = [...serverDetail.channels];
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockImplementation(async () => ({ ...serverDetail, channels })),
      deleteChannel: vi
        .fn()
        .mockImplementation(async (_serverId, channelId) => {
          channels = channels.filter((channel) => channel.id !== channelId);
        }),
    };
    window.history.replaceState(
      null,
      '',
      '/home#server/10000000-0000-4000-8000-000000000001',
    );
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('Eliminar canal de texto general');
    expect(
      screen.getByRole('region', { name: '¿Eliminar #general?' }),
    ).toHaveTextContent('historial se borrará en segundo plano');
    click('Cancelar');
    expect(adapter.deleteChannel).not.toHaveBeenCalled();

    openServerManagement('Canales');

    click('Eliminar canal de texto general');
    click('Eliminar canal');
    expect(
      screen.getByText('Escribí el nombre exacto del canal para confirmar.'),
    ).toBeInTheDocument();
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Escribí general para confirmar'), {
      target: { value: 'general' },
    });
    click('Eliminar canal');
    expect(
      screen.getByRole('button', { name: 'Eliminando canal…' }),
    ).toBeDisabled();
    expect(
      await screen.findByText(
        'Canal general retirado. Su historial se está borrando.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('general')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Administrar servidor' }),
    ).toBeInTheDocument();
    expect(adapter.deleteChannel).toHaveBeenCalledExactlyOnceWith(
      '10000000-0000-4000-8000-000000000001',
      '11000000-0000-4000-8000-000000000001',
      'general',
    );
  });
  it('keeps the channel visible and offers a refresh after deletion is denied', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockResolvedValueOnce(serverDetail)
        .mockResolvedValue({ ...serverDetail, canDeleteChannels: false }),
      deleteChannel: vi
        .fn()
        .mockRejectedValue(
          new ServerError('Ya no tenés permiso para eliminar canales acá.'),
        ),
    };
    window.history.replaceState(
      null,
      '',
      '/home#server/10000000-0000-4000-8000-000000000001',
    );
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('Eliminar canal de texto general');
    fireEvent.change(screen.getByLabelText('Escribí general para confirmar'), {
      target: { value: 'general' },
    });
    click('Eliminar canal');
    expect(
      await screen.findByText('Ya no tenés permiso para eliminar canales acá.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeInTheDocument();
    click('Actualizar canales');
    await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(
        'Tus permisos cambiaron. Ya no podés eliminar canales acá.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Eliminar canal de texto general' }),
    ).toBeNull();
  });
  it('edits a channel name and topic and refreshes navigation with updated data', async () => {
    let channels = [
      { ...serverDetail.channels[0], topic: 'Tema original', version: 1 },
      serverDetail.channels[1],
    ];
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn()
        .mockImplementation(async () => ({ ...serverDetail, channels })),
      updateChannel: vi
        .fn()
        .mockImplementation(async (_serverId, channelId, input) => {
          const updated = {
            ...channels.find((ch) => ch.id === channelId)!,
            name: input.name ?? 'general',
            topic: input.topic,
            version: (input.version ?? 1) + 1,
          };
          channels = channels.map((ch) => (ch.id === channelId ? updated : ch));
          return updated;
        }),
    };
    window.history.replaceState(null, '', `/home#server/${serverDetail.id}`);
    show(adapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('Editar canal de texto general');
    expect(
      screen.getByRole('heading', { name: 'Editar canal' }),
    ).toBeInTheDocument();
    click('Cancelar');
    await waitFor(() =>
      expect(document.querySelector('.channel-edit-dialog')).toBeNull(),
    );
    expect(adapter.updateChannel).not.toHaveBeenCalled();

    openServerManagement('Canales');

    click('Editar canal de texto general');
    fireEvent.change(screen.getByLabelText('Nombre', { selector: 'input' }), {
      target: { value: 'anuncios' },
    });
    fireEvent.change(screen.getByLabelText('Tema (opcional)'), {
      target: { value: 'Anuncios importantes' },
    });
    click('Guardar cambios');
    expect(
      await screen.findByText('Canal anuncios actualizado.'),
    ).toBeInTheDocument();
    expect(adapter.updateChannel).toHaveBeenCalledExactlyOnceWith(
      serverDetail.id,
      serverDetail.channels[0].id,
      {
        name: 'anuncios',
        topic: 'Anuncios importantes',
        version: 1,
      },
    );
  });
});

it('shares the list with a persistent rail and retains dashboard content while expanded', async () => {
  const adapter = {
    ...mockServersAdapter,
    list: vi
      .fn()
      .mockResolvedValue({ servers: [serverDetail], nextCursor: null }),
  };
  show(adapter);
  const entry = await screen.findByRole('button', {
    name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
  });
  const rail = screen.getByRole('complementary', {
    name: 'Navegación principal',
  });
  const create = within(rail).getByRole('button', {
    name: 'Crear servidor desde la barra lateral',
  });
  expect(create.closest('nav')).toBeNull();
  fireEvent.click(
    within(rail).getByRole('button', { name: 'Expandir barra lateral' }),
  );
  expect(document.querySelector('main')).toHaveAttribute('inert');
  expect(
    within(rail).getByRole('button', { name: 'Editar perfil' }),
  ).toBeVisible();
  fireEvent.keyDown(
    within(rail).getByRole('button', { name: 'Contraer barra lateral' }),
    { key: 'Escape' },
  );
  expect(document.querySelector('main')).not.toHaveAttribute('inert');
  expect(
    screen.getByRole('button', {
      name: /^Ir a La Taberna(?:, mensajes sin leer)?$/,
    }),
  ).toBe(entry);
  expect(adapter.list).toHaveBeenCalledOnce();
  fireEvent.click(create);
  expect(
    screen.getByRole('heading', { name: 'Crear servidor' }),
  ).toBeInTheDocument();
});

function render(ui: Parameters<typeof renderBase>[0]) {
  return renderBase(ui, { wrapper: ToastProvider });
}
