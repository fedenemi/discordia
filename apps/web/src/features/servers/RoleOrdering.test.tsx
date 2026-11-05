import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type MembershipAdapter,
  type RolesAdapter,
  type RoleMembersAdapter,
} from '@discordia/shared';
import { ToastProvider } from '../../components/ui/ActionToast';
import {
  assignmentPage,
  memberAdapter,
  membershipId,
} from '../../../../../packages/shared/src/roles/memberRoleTestFixtures';
import {
  role,
  secondRole,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { RolesPanel } from './RolesPanel';

const base = {
  ...role,
  id: '55555555-5555-4555-8555-555555555555',
  name: 'Base',
  hierarchyPosition: 0,
  isDefault: true,
};
const movableRole = { ...role, name: 'Moderators' };
const lowerRole = { ...secondRole, name: 'Helpers' };

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

function setup() {
  const initial = [base, movableRole, lowerRole];
  const reordered = [
    base,
    { ...lowerRole, hierarchyPosition: 1 },
    { ...movableRole, hierarchyPosition: 2, version: 2 },
  ];
  const adapter = {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValueOnce({
        roles: initial,
        accessVersion: '7',
        nextCursor: null,
      })
      .mockResolvedValue({
        roles: reordered,
        accessVersion: '8',
        nextCursor: null,
      }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(base),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    reorder: vi.fn<NonNullable<RolesAdapter['reorder']>>().mockResolvedValue({
      role: reordered[2],
      accessVersion: '8',
    }),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
  const assignments = {
    ...adapter,
    ...memberAdapter(),
  };
  vi.mocked(assignments.readMemberRoles)
    .mockResolvedValueOnce({ ...assignmentPage, accessVersion: '7' })
    .mockResolvedValue({ ...assignmentPage, accessVersion: '8' });
  const membership: MembershipAdapter = {
    current: vi.fn(async () => ({ serverId, membershipId, isOwner: true })),
    leave: vi.fn(async () => undefined),
  };
  render(
    <ToastProvider>
      <RolesPanel
        inline
        serverId={serverId}
        adapter={adapter}
        memberRolesAdapter={assignments}
        membershipAdapter={membership}
      />
    </ToastProvider>,
  );
  return { adapter };
}

it('confirms one keyboard-accessible move and reloads the authoritative order', async () => {
  const { adapter } = setup();
  const move = await screen.findByRole('button', {
    name: `Mover ${movableRole.name} hacia abajo`,
  });
  fireEvent.click(move);
  expect(adapter.reorder).not.toHaveBeenCalled();
  const confirmation = screen.getByRole('region', {
    name: `Confirmar movimiento de ${movableRole.name}`,
  });
  expect(confirmation).toHaveTextContent(`después de ${lowerRole.name}`);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar movimiento' }));
  await waitFor(() =>
    expect(adapter.reorder).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: movableRole.id, beforeRoleId: null, accessVersion: '7' },
      expect.any(AbortSignal),
    ),
  );
  await screen.findByText(/Servers confirmó el nuevo orden/);
  expect(adapter.list).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(
      screen.getByRole('button', {
        name: `Miembros y permisos de ${movableRole.name}, posición 2`,
      }),
    ).toHaveFocus(),
  );
});

it('keeps the base fixed and cancellation sends no mutation', async () => {
  const { adapter } = setup();
  expect(
    await screen.findByText('Rol base: su posición es fija.'),
  ).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: `Mover ${movableRole.name} hacia abajo`,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar movimiento' }));
  expect(adapter.reorder).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('region', {
      name: `Confirmar movimiento de ${movableRole.name}`,
    }),
  ).toBeNull();
});
