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
  type RolePage,
  type ServerRole,
} from '@discordia/shared';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  clickRoleAction as click,
  expandRole,
  openRoleWorkspace as open,
  roleName,
  roleRow,
  roleService,
  roleToggles,
  submitRoleName,
} from '../../test/roleWorkspace';
import { RolesPanel } from './RolesPanel';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const name = () => screen.getByLabelText('Nombre del rol a eliminar');
const typeName = (value: string) =>
  fireEvent.change(name(), { target: { value } });
function select(index = 0) {
  expandRole(index);
  const action = roleRow(index).getByRole('button', { name: /^Eliminar rol/ });
  action.focus();
  fireEvent.click(action);
}
function submit(value = role.name) {
  typeName(value);
  click('Confirmar eliminación');
}

it.each(['button', 'Escape'] as const)(
  'cancels inline deletion with %s without DELETE and restores usable focus',
  async (method) => {
    const { api } = await open();
    select();
    expect(name()).toHaveFocus();
    typeName(role.name);
    if (method === 'button') click('Cancelar eliminación');
    else fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByLabelText('Nombre del rol a eliminar')).toBeNull();
    expect(api.delete).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        roleRow().getByRole('button', { name: /^Eliminar rol/ }),
      ).toHaveFocus(),
    );
  },
);

it.each(['', 'Study TEAM', ' study  TEAM', 'Study  TEAM ', 'study  TEAM'])(
  'rejects any confirmation other than the exact significant name: %j',
  async (value) => {
    const { api } = await open();
    select();
    typeName(value);
    expect(
      screen.getByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeDisabled();
    click('Confirmar eliminación');
    expect(api.delete).not.toHaveBeenCalled();
  },
);

it('sends only the captured UUID/version and filters acknowledged deletion despite stale follow-up rows', async () => {
  const { api } = await open();
  select();
  submit();
  await waitFor(() =>
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: role.id, version: role.version },
      expect.any(AbortSignal),
    ),
  );
  await waitFor(() => expect(roleToggles()).toHaveLength(1));
  expect(roleToggles()[0]).toHaveTextContent('Otro rol');
});

it('targets one of equal-named UUIDs without removing the other', async () => {
  const api = roleService();
  api.list.mockResolvedValue({ roles: [role, secondRole], nextCursor: null });
  await open(api);
  select(1);
  submit();
  await waitFor(() =>
    expect(api.delete.mock.calls[0][1]).toEqual({
      roleId: secondRole.id,
      version: secondRole.version,
    }),
  );
  await waitFor(() => expect(roleToggles()).toHaveLength(1));
  expect(roleToggles()[0]).toHaveTextContent(role.name.replace(/\s+/g, ' '));
});

it('marks the default role and exposes no default-role deletion action', async () => {
  const api = roleService();
  api.list.mockResolvedValue({
    roles: [{ ...role, isDefault: true }],
    nextCursor: null,
  });
  await open(api);
  expandRole();
  expect(screen.getByText('Rol por defecto')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Eliminar rol/ })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Establecer como predeterminado' }),
  ).toBeNull();
});

it('fences deletion during a dirty permission draft, PUT and follow-up reconciliation', async () => {
  const api = roleService();
  const pending = deferred<ServerRole>();
  const refresh = deferred<RolePage>();
  api.replacePermissions.mockReturnValueOnce(pending.promise);
  await open(api);
  expandRole();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Enviar mensajes' }));
  expect(
    roleRow().getByRole('button', { name: /^Eliminar rol/ }),
  ).toBeDisabled();
  api.list.mockReturnValueOnce(refresh.promise);
  click('Guardar permisos');
  const updated = {
    ...role,
    version: 2,
    permissions: role.permissions.filter((p) => p !== 'send_messages'),
  };
  await act(async () => pending.resolve(updated));
  expect(
    roleRow().getByRole('button', { name: /^Eliminar rol/ }),
  ).toBeDisabled();
  await act(async () =>
    refresh.resolve({ roles: [updated], nextCursor: null }),
  );
  select();
  submit();
  await waitFor(() => expect(api.delete.mock.calls[0][1].version).toBe(2));
});

it('serializes duplicate DELETE submissions and blocks close through reconciliation', async () => {
  const api = roleService();
  const pending = deferred<void>();
  const refresh = deferred<RolePage>();
  api.delete.mockReturnValueOnce(pending.promise);
  await open(api);
  select();
  typeName(role.name);
  const button = screen.getByRole('button', { name: 'Confirmar eliminación' });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(name()).toHaveAttribute('readonly');
  expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
  api.list.mockReturnValueOnce(refresh.promise);
  await act(async () => pending.resolve());
  expect(api.delete).toHaveBeenCalledTimes(1);
  await act(async () => refresh.resolve({ roles: [], nextCursor: null }));
  expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeEnabled();
});

it('does not allow creation to compete with deletion or deletion with creation', async () => {
  const api = roleService();
  const pending = deferred<ServerRole>();
  api.create.mockReturnValueOnce(pending.promise);
  await open(api);
  expandRole();
  roleName('Pending');
  submitRoleName();
  expect(
    roleRow().getByRole('button', { name: /^Eliminar rol/ }),
  ).toBeDisabled();
  expect(api.delete).not.toHaveBeenCalled();
  await act(async () => pending.resolve(role));
});

it('keeps safe denial inline and requires fresh name consent for an explicit retry', async () => {
  const api = roleService();
  api.delete.mockRejectedValueOnce(new RoleError('forbidden'));
  await open(api);
  select();
  submit();
  await screen.findByText(new RoleError('forbidden').message);
  expect(name()).toHaveValue('');
  typeName(role.name);
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeEnabled(),
  );
  click('Confirmar eliminación');
  await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2));
});

it.each(['version_conflict', 'default_role', 'unavailable'] as const)(
  'reconciles %s with reads and never substitutes a new revision into an old command',
  async (code) => {
    const api = roleService();
    api.delete.mockRejectedValueOnce(new RoleError(code));
    await open(api);
    select();
    api.list.mockResolvedValue({
      roles: [{ ...role, version: 8, isDefault: code === 'default_role' }],
      nextCursor: null,
    });
    submit();
    await screen.findByText(new RoleError(code).message);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/rol .*eliminado\./i)).toBeNull();
    const confirm = screen.queryByRole('button', {
      name: 'Confirmar eliminación',
    });
    if (confirm) expect(confirm).toBeDisabled();
  },
);

it('requires acknowledgement for uncertain deletion, preserves it across close and token renewal, and never automatically repeats DELETE', async () => {
  const api = roleService();
  api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
  await open(api);
  select();
  submit();
  await screen.findByText(new RoleError('deletion_uncertain').message);
  expect(api.delete).toHaveBeenCalledTimes(1);
  click('Cancelar eliminación');
  click('Cerrar roles');
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  click('Roles');
  select();
  typeName(role.name);
  expect(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole('checkbox', {
      name: 'Reconozco que la eliminación anterior pudo haberse completado',
    }),
  );
  click('Confirmar eliminación');
  await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2));
});

it('keeps confirmed deletion visible independently of a failed follow-up read', async () => {
  const api = roleService();
  await open(api);
  select();
  api.list.mockRejectedValueOnce(new RoleError('network_error'));
  submit();
  await screen.findByText(new RoleError('network_error').message);
  expect(api.delete).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(roleToggles()).toHaveLength(1));
});

it('clears protected content after session expiry and keeps it hidden on reopen', async () => {
  const api = roleService();
  api.delete.mockRejectedValueOnce(new RoleError('session_expired'));
  await open(api);
  select();
  submit();
  await screen.findByText(new RoleError('session_expired').message);
  expect(screen.queryByLabelText('Nombre del rol a eliminar')).toBeNull();
  click('Cerrar roles');
  click('Roles');
  expect(
    screen.queryByRole('region', { name: 'Catálogo de roles' }),
  ).toBeNull();
});

it.each(['server', 'adapter', 'login', 'unmount'] as const)(
  'retires an in-flight DELETE on %s replacement and ignores late acknowledgement',
  async (kind) => {
    const api = roleService();
    const pending = deferred<void>();
    api.delete.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    select();
    submit();
    const signal = api.delete.mock.calls[0][2];
    if (kind === 'unmount') view.unmount();
    else {
      if (kind === 'login')
        act(() =>
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'new-login' },
          }),
        );
      view.rerender(
        <RolesPanel
          serverId={kind === 'server' ? otherServerId : serverId}
          adapter={kind === 'adapter' ? roleService() : api}
        />,
      );
    }
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve());
    expect(screen.queryByText(/rol .*eliminado\./i)).toBeNull();
  },
);
