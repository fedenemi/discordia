import {
  ActionToastProvider,
  InvitationJoinError,
  layout,
  useActionToasts,
  type MembershipAdapter,
} from '@discordia/shared';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SignedIn } from '../app/SignedIn';
import { Menu, ToastHost } from '../design/overlays';
import {
  JoinServerDialog,
  LeaveServerDialog,
} from '../features/servers/ServerDialogs';
import { takeInvitationToken } from '../platform/recoveryLink';
import {
  createLocalWorkspaceServices,
  type WorkspaceServices,
} from '../platform/services';
import { user } from '../test/user';
import { ChannelList, type ListCategory } from './ChannelList';
import { ServerRail } from './ServerRail';
import { Shell } from './Shell';

const categories: ListCategory[] = [
  {
    id: null,
    name: 'General',
    channels: [
      { id: 'c1', name: 'general', kind: 'text', unread: true },
      {
        id: 'c2',
        name: 'anuncios',
        kind: 'text',
        muted: true,
        mentioned: true,
      },
    ],
  },
  { id: 'k1', name: 'Proyecto', channels: [] },
];

function transfer(id: string) {
  const data = new Map([['application/x-discordia-channel', id]]);
  return {
    types: [...data.keys()],
    getData: (type: string) => data.get(type) ?? '',
    setData: (type: string, value: string) => data.set(type, value),
    effectAllowed: 'move',
  };
}

describe('shell frame', () => {
  it('resizes the sidebar with the keyboard and the pointer', () => {
    render(
      <Shell rail={null} sidebar={null} dock={null} topBar={null}>
        contenido
      </Shell>,
    );
    const handle = screen.getByRole('separator');
    const start = Number(handle.getAttribute('aria-valuenow'));
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle).toHaveAttribute('aria-valuenow', String(start + 12));
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(handle).toHaveAttribute('aria-valuenow', String(start));

    fireEvent.pointerDown(handle, { clientX: start });
    fireEvent.pointerMove(window, { clientX: 10_000 });
    fireEvent.pointerUp(window);
    expect(handle).toHaveAttribute(
      'aria-valuenow',
      String(layout.sidebarMaxWidth),
    );
    expect(localStorage.getItem('discordia.sidebarWidth')).toBe(
      String(layout.sidebarMaxWidth),
    );
  });

  it('opens rail menus and offers more pages', async () => {
    const onServerMenu = vi.fn();
    const onLoadMore = vi.fn();
    const onAdd = vi.fn();
    render(
      <ServerRail
        servers={[{ id: 's1', name: 'Club de Ajedrez', mentioned: true }]}
        selected="home"
        onSelect={() => undefined}
        onAdd={onAdd}
        onServerMenu={onServerMenu}
        onLoadMore={onLoadMore}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Club de Ajedrez' }),
    ).toHaveTextContent('CD');
    expect(
      screen.getByRole('img', { name: 'Te mencionaron' }),
    ).toBeInTheDocument();
    fireEvent.contextMenu(
      screen.getByRole('button', { name: 'Club de Ajedrez' }),
    );
    expect(onServerMenu).toHaveBeenCalled();
    await user.click(
      screen.getByRole('button', { name: 'Cargar más servidores' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Agregar un servidor' }),
    );
    expect(onLoadMore).toHaveBeenCalled();
    expect(onAdd).toHaveBeenCalled();
  });
});

describe('channel list', () => {
  it('reports drops on rows and on category headers', () => {
    const onMoveChannel = vi.fn();
    render(
      <ChannelList
        title="Servidor"
        categories={categories}
        onSelect={() => undefined}
        onMoveChannel={onMoveChannel}
      />,
    );
    const row = screen.getByRole('button', { name: /anuncios/ });
    const dataTransfer = transfer('c1');
    fireEvent.dragStart(screen.getByRole('button', { name: 'general' }), {
      dataTransfer,
    });
    fireEvent.dragOver(row, { dataTransfer });
    expect(row.className).toContain('is-drop-target');
    fireEvent.dragLeave(row);
    expect(row.className).not.toContain('is-drop-target');
    fireEvent.drop(row, { dataTransfer });
    expect(onMoveChannel).toHaveBeenCalledWith('c1', null, 1);

    const header = screen.getByRole('button', {
      name: 'Proyecto',
    }).parentElement!;
    fireEvent.dragOver(header, { dataTransfer });
    fireEvent.drop(header, { dataTransfer });
    expect(onMoveChannel).toHaveBeenLastCalledWith('c1', 'k1', 0);
  });

  it('collapses a category and opens its context menu', async () => {
    const onCategoryMenu = vi.fn();
    render(
      <ChannelList
        title="Servidor"
        categories={categories}
        onSelect={() => undefined}
        onCategoryMenu={onCategoryMenu}
      />,
    );
    const header = screen.getByRole('button', { name: 'General' });
    await user.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'general' })).toBeNull(),
    );
    fireEvent.contextMenu(header);
    expect(onCategoryMenu).toHaveBeenCalledWith(
      categories[0],
      expect.anything(),
    );
  });
});

describe('overlays', () => {
  it('moves through a menu with the keyboard and closes outside', async () => {
    const onClose = vi.fn();
    const first = vi.fn();
    render(
      <Menu
        label="Acciones"
        anchor={{ x: 10, y: 10 }}
        onClose={onClose}
        items={[
          { label: 'Uno', onSelect: first },
          { label: 'Dos', onSelect: () => undefined, checked: true },
          { label: 'Tres', onSelect: () => undefined, danger: true },
        ]}
      />,
    );
    const menu = screen.getByRole('menu', { name: 'Acciones' });
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Uno' })).toHaveFocus(),
    );
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitem', { name: 'Tres' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'End' });
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(screen.getByRole('menuitem', { name: 'Uno' })).toHaveFocus();
    expect(screen.getByRole('menuitemradio', { name: /Dos/ })).toBeChecked();

    await user.click(screen.getByRole('menuitem', { name: 'Uno' }));
    expect(first).toHaveBeenCalled();
    fireEvent.keyDown(menu, { key: 'Escape' });
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('shows one toast at a time and dismisses errors by hand', async () => {
    function Publisher() {
      const toasts = useActionToasts();
      useEffect(() => {
        toasts?.publish('No se pudo guardar', 'error');
        toasts?.publish('Listo', 'success');
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    }
    render(
      <ActionToastProvider>
        <Publisher />
        <ToastHost />
      </ActionToastProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo');
    expect(screen.queryByText('Listo')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Listo');
  });
});

function withServices(
  node: React.ReactNode,
  overrides: Partial<WorkspaceServices> = {},
) {
  return render(
    <SignedIn
      services={{ ...createLocalWorkspaceServices(), ...overrides }}
      readPlatformStatus={async () => {
        throw new Error('platform_status_unavailable');
      }}
    >
      {node}
    </SignedIn>,
  );
}

describe('joining and leaving', () => {
  const token = 'b'.repeat(43);

  it('redeems an invitation and reports the server joined', async () => {
    const redeemInvitation = vi.fn(async () => ({
      serverId: 's9',
      joined: true,
    }));
    const onJoined = vi.fn();
    withServices(
      <JoinServerDialog
        onClose={() => undefined}
        onJoined={onJoined}
        initialToken={token}
      />,
      { redeemInvitation },
    );
    await user.click(screen.getByRole('button', { name: 'Unirme' }));
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith('s9'));
    expect(redeemInvitation).toHaveBeenCalledWith(
      token,
      expect.any(AbortSignal),
    );
  });

  it('offers the app hand-off for a link opened on an Android browser', () => {
    const agent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 16) Mobile Safari/537.36');
    withServices(
      <JoinServerDialog
        onClose={() => undefined}
        onJoined={() => undefined}
        initialToken={token}
      />,
    );
    expect(
      screen.getByRole('link', { name: /en la app de Android/ }),
    ).toHaveAttribute('href', `discordia://invite#token=${token}`);
    agent.mockRestore();
  });

  it('shows why an invitation could not be used', async () => {
    withServices(
      <JoinServerDialog
        onClose={() => undefined}
        onJoined={() => undefined}
        initialToken={token}
      />,
      {
        redeemInvitation: async () => {
          throw new InvitationJoinError('unavailable');
        },
      },
    );
    await user.click(screen.getByRole('button', { name: 'Unirme' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no está disponible',
    );
  });

  it('takes an invitation token out of the address bar', () => {
    const replaceState = vi.fn();
    const location = {
      href: `https://app.test/invite#token=${token}`,
      pathname: '/invite',
      search: '',
    } as Location;
    const history = { replaceState } as unknown as History;
    expect(takeInvitationToken(location, history)).toBe(token);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/invite');
  });

  it('leaves a server after checking the membership', async () => {
    let member = true;
    const membership: MembershipAdapter = {
      current: vi.fn(async () =>
        member ? { serverId: 's1', membershipId: 'm1', isOwner: false } : null,
      ),
      leave: vi.fn(async () => {
        member = false;
      }),
    };
    const onLeft = vi.fn();
    await act(async () => {
      const { setActiveSession } = await import('@discordia/shared');
      setActiveSession({
        accessToken: 'a.b.c',
        tokenType: 'Bearer',
        accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        identity: { userId: 'u1', sessionId: 'x1', isStaff: false },
      });
    });
    withServices(
      <LeaveServerDialog
        server={{ id: 's1', name: 'Cine' }}
        membership={membership}
        onClose={() => undefined}
        onLeft={onLeft}
      />,
    );
    const leave = screen.getByRole('button', { name: 'Salir del servidor' });
    await waitFor(() => expect(leave).toBeEnabled());
    await user.click(leave);
    await waitFor(() => expect(onLeft).toHaveBeenCalled());
    expect(membership.leave).toHaveBeenCalledWith(
      's1',
      'm1',
      expect.any(AbortSignal),
    );
  });
});
