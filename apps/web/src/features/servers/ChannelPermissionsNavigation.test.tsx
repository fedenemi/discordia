import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ServerDetail,
} from '@discordia/shared';
import {
  role,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  channelId,
  overrideAdapter,
} from '../../../../../packages/shared/src/roles/channelRoleOverrides.testFixtures';
import { openServerManagement } from '../../test/serverManagement';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ServersScreen } from './ServersScreen';
const user = { displayName: 'Learner', email: 'learner@example.test' };
const server: ServerDetail = {
  id: role.serverId,
  name: 'Study',
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  categories: [],
  canManageChannelPermissions: true,
  canDeleteChannels: false,
  channels: [
    { id: channelId, name: 'general', kind: 'text', position: 0, version: 1 },
  ],
};
beforeEach(() => {
  setActiveSession(session);
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home#server/' + server.id);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('wires the editor without channel deletion authority and retains the draft across administration sections and closing', async () => {
  const overrides = overrideAdapter();
  const roles = {
    ...testRolesAdapter,
    list: vi.fn(async () => ({ roles: [role], nextCursor: null })),
  };
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn()}
      adapter={{ ...mockServersAdapter, open: vi.fn(async () => server) }}
      messagesAdapter={mockChannelMessagesAdapter}
      rolesAdapter={roles}
      channelRoleOverridesAdapter={overrides}
    />,
  );
  await screen.findByRole('heading', { name: 'Study' });
  expect(overrides.read).not.toHaveBeenCalled();
  openServerManagement('Canales');
  await screen.findByRole('option', { name: /posición 1/ });
  fireEvent.change(screen.getByRole('combobox', { name: 'Canal' }), {
    target: { value: channelId },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Rol' }), {
    target: { value: role.id },
  });
  await screen.findByRole('group', { name: 'Enviar mensajes' });
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Enviar mensajes' })).getByRole(
      'radio',
      { name: 'Permitir' },
    ),
  );
  await act(async () => openServerManagement('Roles y permisos'));
  openServerManagement('Canales');
  expect(
    within(screen.getByRole('group', { name: 'Enviar mensajes' })).getByRole(
      'radio',
      { name: 'Permitir' },
    ),
  ).toBeChecked();
  const close = screen.getByRole('button', { name: 'Volver a los canales' });
  fireEvent.click(close);
  openServerManagement('Canales');
  expect(
    within(screen.getByRole('group', { name: 'Enviar mensajes' })).getByRole(
      'radio',
      { name: 'Permitir' },
    ),
  ).toBeChecked();
  await act(async () =>
    setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
  );
  expect(overrides.read).toHaveBeenCalledTimes(1);
  expect(overrides.replace).not.toHaveBeenCalled();
});
