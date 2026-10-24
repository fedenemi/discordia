import { ToastProvider } from '../components/ui/ActionToast';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { vi } from 'vitest';
import type {
  RolesAdapter,
  RoleMembersAdapter,
  ProfileNamesReader,
} from '@discordia/shared';
import {
  role,
  secondRole,
  serverId,
} from '../../../../packages/shared/src/roles/testFixtures';
import { RolesPanel } from '../features/servers/RolesPanel';

export function roleService() {
  return {
    list: vi.fn<RolesAdapter['list']>().mockResolvedValue({
      roles: [role, { ...secondRole, name: 'Otro rol' }],
      nextCursor: null,
    }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue({ ...role, isDefault: true }),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockImplementation(async (_id, roleId, input) => ({
        ...role,
        id: roleId,
        ...input,
        version: input.version + 1,
      })),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}

export const clickRoleAction = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }));
export const roleToggles = () =>
  screen.getAllByRole<HTMLButtonElement>('button', {
    name: /^Miembros y permisos de/,
  });
export const roleCatalog = () =>
  screen.getByRole('region', { name: 'Catálogo de roles' });
export const roleRow = (index = 0) =>
  within(roleToggles()[index].closest('li')!);

export async function openRoleWorkspace(
  api = roleService(),
  namesReader?: ProfileNamesReader,
) {
  const view = render(
    <RolesPanel serverId={serverId} adapter={api} namesReader={namesReader} />,
    { wrapper: ToastProvider },
  );
  clickRoleAction('Roles');
  await waitFor(() =>
    expect(roleCatalog()).toHaveAttribute('aria-busy', 'false'),
  );
  return { api, view };
}

export function expandRole(index = 0) {
  const toggle = roleToggles()[index];
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return toggle;
}

export function roleName(value: string) {
  if (!screen.queryByLabelText('Nombre del rol')) clickRoleAction('Crear rol');
  const input = screen.getByLabelText('Nombre del rol');
  fireEvent.change(input, { target: { value } });
  return input;
}

export function submitRoleName() {
  fireEvent.submit(screen.getByLabelText('Nombre del rol').closest('form')!);
}
