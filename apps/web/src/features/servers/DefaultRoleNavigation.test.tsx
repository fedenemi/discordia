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
  type RolesAdapter,
  type RoleMembersAdapter,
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
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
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
describe('Web default-role navigation', () => {
  it('loads the inline role catalog without channel-management authority and retains it across section switches', async () => {
    setActiveSession(session);
    const adapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue(serverDetail),
    };
    window.history.replaceState(null, '', '/home#server/' + serverDetail.id);
    const rolesAdapter = {
      ...testRolesAdapter,
      list: vi
        .fn()
        .mockResolvedValue({ roles: [defaultRole], nextCursor: null }),
    };
    show(adapter, rolesAdapter);
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(rolesAdapter.list).not.toHaveBeenCalled();
    openServerManagement('Roles y permisos');
    expect(await screen.findByText('Rol por defecto')).toBeInTheDocument();
    expect(rolesAdapter.list).toHaveBeenCalledExactlyOnceWith(
      serverDetail.id,
      null,
      expect.any(AbortSignal),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Miembros y permisos/ }),
    );
    expect(
      screen.queryByRole('button', { name: 'Establecer como predeterminado' }),
    ).toBeNull();
    openServerManagement('Canales');
    openServerManagement('Roles y permisos');
    expect(rolesAdapter.list).toHaveBeenCalledTimes(1);
  });
  it('retires an in-flight catalog read when leaving the server workspace', async () => {
    setActiveSession(session);
    window.history.replaceState(null, '', '/home#server/' + serverDetail.id);
    const pending = deferred<RolePage>();
    const rolesAdapter = {
      ...testRolesAdapter,
      list: vi.fn().mockReturnValue(pending.promise),
    };
    const view = render(
      <ServersScreen
        user={user}
        profile={vi.fn()}
        logout={vi.fn()}
        logoutBusy={false}
        logoutError=""
        refreshSession={vi.fn()}
        adapter={{
          ...mockServersAdapter,
          open: vi.fn().mockResolvedValue(serverDetail),
        }}
        messagesAdapter={mockChannelMessagesAdapter}
        rolesAdapter={rolesAdapter}
      />,
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Roles y permisos');
    const signal = rolesAdapter.list.mock.calls[0][2];
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () =>
      pending.resolve({ roles: [defaultRole], nextCursor: null }),
    );
    expect(screen.queryByText('Rol por defecto')).toBeNull();
  });
});
