import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type ServerRole,
} from '@discordia/shared';
import {
  deferred,
  role,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  permissionLabels,
  type EditableRolePermission as RolePermission,
} from '../../../../../scripts/rolePermissionEditor.contract';
import {
  clickRoleAction as click,
  expandRole,
  openRoleWorkspace as open,
  roleRow,
  roleService,
  roleToggles,
} from '../../test/roleWorkspace';
import { RolesPanel } from './RolesPanel';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const checkbox = (permission: RolePermission) =>
  screen.getByRole<HTMLInputElement>('checkbox', {
    name: permissionLabels[permission],
  });
const toggle = (permission: RolePermission) =>
  fireEvent.click(checkbox(permission));
const save = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Guardar permisos' });

it.each(Object.keys(permissionLabels) as RolePermission[])(
  'binds the authoritative explicit grant to a native labelled checkbox: %s',
  async (permission) => {
    await open();
    expandRole();
    const control = checkbox(permission);
    expect(control.tagName).toBe('INPUT');
    expect(control.type).toBe('checkbox');
    expect(control.labels?.length).toBeGreaterThan(0);
    expect(control.checked).toBe(
      role.permissions.some((candidate) => candidate === permission),
    );
  },
);

it.each([false, true])(
  'expands a role and disables unchanged save including default=%s',
  async (isDefault) => {
    const api = roleService();
    api.list.mockResolvedValue({
      roles: [{ ...role, isDefault }],
      nextCursor: null,
    });
    await open(api);
    expandRole();
    expect(screen.getAllByRole('checkbox')).toHaveLength(
      Object.keys(permissionLabels).length,
    );
    expect(save()).toBeDisabled();
    fireEvent.click(save());
    expect(api.replacePermissions).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Usar permisos guardados' }),
    ).toBeNull();
    if (isDefault)
      expect(screen.getByText('Rol por defecto')).toBeInTheDocument();
  },
);

it('sends the full edited grant set and captured version, then announces success in a bottom notification', async () => {
  const api = roleService();
  const expected = role.permissions.filter((p) => p !== 'send_messages');
  const updated = { ...role, permissions: expected, version: 2 };
  api.replacePermissions.mockResolvedValueOnce(updated);
  await open(api);
  expandRole();
  toggle('send_messages');
  api.list.mockResolvedValue({ roles: [updated], nextCursor: null });
  click('Guardar permisos');
  await waitFor(() =>
    expect(api.replacePermissions).toHaveBeenCalledExactlyOnceWith(
      serverId,
      role.id,
      { permissions: expected, version: role.version },
      expect.any(AbortSignal),
    ),
  );
  expect(
    await screen.findByText('Cambios guardados correctamente.'),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('region', { name: /permisos guardados/i }),
  ).toBeNull();
  expect(checkbox('send_messages')).not.toBeChecked();
  expect(save()).toBeDisabled();
});

it('can explicitly replace permissions with an empty set', async () => {
  const api = roleService();
  await open(api);
  expandRole();
  for (const permission of role.permissions)
    if (permission !== 'mention_everyone') toggle(permission);
  click('Guardar permisos');
  await waitFor(() =>
    expect(api.replacePermissions.mock.calls[0][2]).toEqual({
      permissions: [],
      version: role.version,
    }),
  );
});

it('discards only the draft, keeps the role expanded and performs no write', async () => {
  const { api } = await open();
  const trigger = expandRole();
  toggle('send_messages');
  click('Descartar cambios');
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(checkbox('send_messages')).toBeChecked();
  expect(save()).toBeDisabled();
  expect(api.replacePermissions).not.toHaveBeenCalled();
});

it('requires explicit discard before switching away from a dirty role', async () => {
  await open();
  expandRole();
  toggle('send_messages');
  fireEvent.click(roleToggles()[1]);
  expect(roleToggles()[0]).toHaveAttribute('aria-expanded', 'true');
  expect(
    screen.getByText('Descartá los cambios antes de elegir otro rol.'),
  ).toBeInTheDocument();
  click('Descartar cambios');
  expandRole(1);
  expect(roleToggles()[1]).toHaveAttribute('aria-expanded', 'true');
});

it('serializes PUT and fences creation, other roles, checkboxes, deletion and dismissal until it settles', async () => {
  const api = roleService();
  const pending = deferred<ServerRole>();
  api.replacePermissions.mockReturnValueOnce(pending.promise);
  await open(api);
  expandRole();
  toggle('send_messages');
  const submit = save();
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Crear rol' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
  expect(roleToggles()[1]).toBeDisabled();
  expect(checkbox('view_channels')).toBeDisabled();
  expect(
    roleRow().getByRole('button', { name: /^Eliminar rol/ }),
  ).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await act(async () =>
    pending.resolve({
      ...role,
      permissions: role.permissions.filter((p) => p !== 'send_messages'),
      version: 2,
    }),
  );
});

it.each([
  'network_error',
  'update_uncertain',
  'version_conflict',
  'forbidden',
  'unavailable',
] as const)(
  'shows safe %s recovery without silently replaying or clearing fences on discard',
  async (code) => {
    const api = roleService();
    api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
    await open(api);
    expandRole();
    toggle('send_messages');
    click('Guardar permisos');
    await waitFor(() =>
      expect(api.replacePermissions).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Guardando permisos…' }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(/private upstream/)).toBeNull();
    const discard = screen.queryByRole('button', { name: 'Descartar cambios' });
    if (discard) fireEvent.click(discard);
    const submit = screen.queryByRole('button', { name: 'Guardar permisos' });
    if (submit) expect(submit).toBeDisabled();
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  },
);

it('rejects an acknowledgement with different grants as uncertain', async () => {
  const api = roleService();
  api.replacePermissions.mockResolvedValueOnce({ ...role, version: 2 });
  await open(api);
  expandRole();
  toggle('send_messages');
  click('Guardar permisos');
  await screen.findByText(new RoleError('update_uncertain').message);
  expect(save()).toBeDisabled();
  expect(screen.queryByText('Cambios guardados correctamente.')).toBeNull();
});

it('keeps acknowledged-save feedback independent of a failed follow-up read', async () => {
  const api = roleService();
  await open(api);
  expandRole();
  toggle('send_messages');
  api.list.mockRejectedValueOnce(new RoleError('network_error'));
  click('Guardar permisos');
  expect(
    await screen.findByText('Cambios guardados correctamente.'),
  ).toBeInTheDocument();
  expect(
    screen.getAllByText(new RoleError('network_error').message).length,
  ).toBeGreaterThan(0);
  expect(api.replacePermissions).toHaveBeenCalledTimes(1);
});

it('retains the draft across same-login token renewal', async () => {
  const { api } = await open();
  expandRole();
  toggle('send_messages');
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(checkbox('send_messages')).not.toBeChecked();
  expect(save()).toBeEnabled();
  expect(api.list).toHaveBeenCalledTimes(1);
});

it.each(['server', 'adapter', 'login'] as const)(
  'retires pending permission work after %s replacement',
  async (kind) => {
    const api = roleService();
    const pending = deferred<ServerRole>();
    api.replacePermissions.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    expandRole();
    toggle('send_messages');
    click('Guardar permisos');
    const signal = api.replacePermissions.mock.calls[0][3];
    const next = roleService();
    if (kind === 'login')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'new-login' },
        }),
      );
    view.rerender(
      <RolesPanel
        serverId={
          kind === 'server' ? '99999999-9999-4999-8999-999999999999' : serverId
        }
        adapter={kind === 'adapter' ? next : api}
      />,
    );
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve({ ...role, version: 2 }));
    expect(screen.queryByText('Cambios guardados correctamente.')).toBeNull();
  },
);

it('saves the reaction grant together with existing permissions', async () => {
  const api = roleService();
  await open(api);
  expandRole();
  toggle('add_reactions');
  click('Guardar permisos');
  await waitFor(() =>
    expect(api.replacePermissions).toHaveBeenCalledWith(
      serverId,
      role.id,
      {
        permissions: [...role.permissions, 'add_reactions'].sort(),
        version: role.version,
      },
      expect.any(AbortSignal),
    ),
  );
});
