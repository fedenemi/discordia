import { openServerManagement } from '../../test/serverManagement';
import {
  cleanup,
  fireEvent,
  getDefaultNormalizer,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  mockServersAdapter,
  setActiveSession,
  setAuthenticatedUser,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServersAdapter,
} from '@discordia/shared';
import {
  role,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { App } from '../../App';

beforeEach(() => {
  setAuthenticatedUser({ displayName: 'Member', email: 'member@example.test' });
  setActiveSession({
    ...session,
    accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  });
  window.history.replaceState(null, '', `/home#server/${serverId}`);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web role wiring from the existing server-detail route', () => {
  it('threads the App adapter to member-accessible Roles and preserves detail/channel navigation', async () => {
    const rolesAdapter: RolesAdapter & RoleMembersAdapter = {
      list: vi.fn(async () => ({ roles: [role], nextCursor: null })),
      create: vi.fn(async () => role),
      selectDefault: vi.fn(async () => role),
      delete: vi.fn(async () => {}),
      replacePermissions: vi.fn(async () => role),
      listMembers: vi
        .fn<RoleMembersAdapter['listMembers']>()
        .mockResolvedValue({ members: [], nextCursor: null }),
    };
    const serversAdapter: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => ({
        id: serverId,
        name: 'Role community',
        ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        orderVersion: '1',
        categories: [],
        canDeleteChannels: false,
        channels: [
          {
            id: 'channel-1',
            name: 'general',
            kind: 'text' as const,
            position: 0,
            version: 1,
          },
        ],
      })),
    };
    render(
      <App
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={vi.fn(async () => undefined)}
        refreshSession={vi.fn(async () => undefined)}
        recoveryAdapter={mockAuthAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        serversAdapter={serversAdapter}
        rolesAdapter={rolesAdapter}
      />,
    );
    await screen.findByRole('heading', { name: 'Role community' });
    openServerManagement('Roles y permisos');
    const catalog = within(
      screen.getByRole('region', { name: 'Catálogo de roles' }),
    );
    expect(
      await catalog.findByText(role.name, {
        normalizer: getDefaultNormalizer({
          trim: false,
          collapseWhitespace: false,
        }),
      }),
    ).toBeInTheDocument();
    expect(rolesAdapter.list).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cerrar roles' })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Administrar servidor' }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe(`#server/${serverId}`);
    fireEvent.click(
      screen.getByRole('button', { name: 'Volver a los canales' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Abrir canal general' }),
    );
    await waitFor(() =>
      expect(window.location.hash).toBe(
        `#server/${serverId}/channel/channel-1`,
      ),
    );
    expect(rolesAdapter.create).not.toHaveBeenCalled();
  });
});
