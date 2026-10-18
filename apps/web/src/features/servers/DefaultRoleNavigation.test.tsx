import { openServerManagement } from '../../test/serverManagement';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ServersAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
  type RolePage,
  type ServerDetail,
} from '@discordia/shared';
import {
  deferred,
  defaultRole,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { ServersScreen } from './ServersScreen';
import { testRolesAdapter } from '../../test/rolesAdapter';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const serverDetail: ServerDetail = {
  id: defaultRole.serverId,
  name: 'La Taberna',
  orderVersion: '1',
  canDeleteChannels: false,
  categories: [],
  channels: [],
};
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home');
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function show(
  adapter: ServersAdapter,
  rolesAdapter: RolesAdapter & RoleMembersAdapter,
) {
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      adapter={adapter}
      messagesAdapter={mockChannelMessagesAdapter}
      rolesAdapter={rolesAdapter}
    />,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
describe('Web default-role setting navigation (DIS-188)', () => {
  it('offers the setting without channel-management authority, forwards the supplied adapter and retires reads on close/back', async () => {
    setActiveSession(session);
    const detail = { ...serverDetail, canDeleteChannels: false };
    const adapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({ servers: [detail], nextCursor: null }),
      open: vi.fn().mockResolvedValue(detail),
    };
    const pending = deferred<RolePage>();
    const rolesAdapter: RolesAdapter & RoleMembersAdapter = {
      list: vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue({
          roles: [{ ...defaultRole, serverId: detail.id }],
          nextCursor: null,
        }),
      create: vi.fn(),
      replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
      selectDefault: vi.fn(),
      delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
      listMembers: vi
        .fn<RoleMembersAdapter['listMembers']>()
        .mockResolvedValue({ members: [], nextCursor: null }),
    };
    show(adapter, rolesAdapter);
    await screen.findByRole('button', { name: 'Ir a La Taberna' });
    click('Ir a La Taberna');
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Roles y permisos');
    click('Rol predeterminado');
    expect(rolesAdapter.list).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      null,
      expect.any(AbortSignal),
    );
    click('Cerrar rol predeterminado');
    expect(vi.mocked(rolesAdapter.list).mock.calls[0][2].aborted).toBe(true);
    expect(
      screen.queryByRole('combobox', { name: 'Rol para futuros ingresos' }),
    ).toBeNull();
    openServerManagement('Roles y permisos');
    click('Rol predeterminado');
    await screen.findByText(/Rol predeterminado actual:/);
    await act(async () => pending.resolve({ roles: [], nextCursor: null }));
    expect(
      screen.queryByText(/No hay roles en las páginas cargadas/),
    ).toBeNull();
    expect(rolesAdapter.list).toHaveBeenCalledTimes(2);
    click('Cambiar servidor');
    expect(
      screen.getByRole('button', { name: 'Contraer barra lateral' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Empezá a conversar')).toBeNull();
    expect(screen.getByRole('combobox').closest('[inert]')).not.toBeNull();
    expect(rolesAdapter.selectDefault).not.toHaveBeenCalled();
  });

  it('uses the required roles adapter for the server detail panels', async () => {
    window.history.replaceState(null, '', '/home#server/' + serverDetail.id);
    show(
      {
        ...mockServersAdapter,
        open: vi.fn().mockResolvedValue(serverDetail),
      },
      testRolesAdapter,
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Roles y permisos');
    expect(
      screen.getByRole('button', { name: 'Rol predeterminado' }),
    ).toBeInTheDocument();
  });
});
