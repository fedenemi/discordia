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
  openRoleWorkspace as open,
  roleCatalog,
  roleName,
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

it('opens the role list with a dashed creation action and preserves a dismissed draft', async () => {
  const { api } = await open();
  expect(roleToggles()).toHaveLength(2);
  expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
  const input = roleName('Borrador');
  expect(input).toHaveAttribute('aria-keyshortcuts', 'Enter Escape');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
  click('Crear rol');
  expect(screen.getByLabelText('Nombre del rol')).toHaveValue('Borrador');
  fireEvent.pointerDown(roleCatalog());
  expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
  expect(api.create).not.toHaveBeenCalled();
  expect(api.list).toHaveBeenCalledTimes(1);
});

it('announces an empty catalog after a completed read', async () => {
  const api = roleService();
  api.list.mockResolvedValue({ roles: [], nextCursor: null });
  await open(api);
  expect(screen.getByText('Todavía no hay roles.')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Consultar roles guardados' }),
  ).toBeNull();
});

it.each([
  '',
  '   ',
  'a'.repeat(101),
  '😀'.repeat(101),
  'Bad\tname',
  'Bad\u00a0name',
  'Bad\u200bname',
])(
  'associates invalid-name feedback and prevents creation: %j',
  async (value) => {
    const { api } = await open();
    const input = roleName(value);
    submitRoleName();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(
      document.getElementById(input.getAttribute('aria-describedby')!),
    ).toHaveAttribute('role', 'alert');
    expect(api.create).not.toHaveBeenCalled();
  },
);

it.each(['  Study  TEAM  ', '😀'.repeat(100)])(
  'submits the valid name with only outer spaces normalized: %s',
  async (value) => {
    const { api } = await open();
    expect(roleName(value)).not.toHaveAttribute('maxlength');
    submitRoleName();
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledExactlyOnceWith(
        serverId,
        { name: value.trim() },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText('Nombre del rol')).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeEnabled();
  },
);

it('serializes submissions and prevents dismissal while creation is pending', async () => {
  const api = roleService();
  const pending = deferred<ServerRole>();
  api.create.mockReturnValueOnce(pending.promise);
  await open(api);
  const input = roleName('Nuevo');
  act(() => {
    submitRoleName();
    submitRoleName();
  });
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(input).toHaveAttribute('readonly');
  expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
  fireEvent.keyDown(input, { key: 'Escape' });
  fireEvent.pointerDown(roleCatalog());
  expect(input).toBeInTheDocument();
  await act(async () => pending.resolve(role));
  await waitFor(() =>
    expect(screen.queryByLabelText('Nombre del rol')).toBeNull(),
  );
});

it('retains the draft after a safe denial and allows an explicit retry', async () => {
  const api = roleService();
  api.create.mockRejectedValueOnce(new RoleError('forbidden'));
  await open(api);
  roleName('Intento');
  submitRoleName();
  await screen.findByText(new RoleError('forbidden').message);
  expect(screen.getByLabelText('Nombre del rol')).toHaveValue('Intento');
  submitRoleName();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
});

it('retains uncertain creation across edits, dismissal and token renewal without automatic replay', async () => {
  const api = roleService();
  api.create.mockRejectedValueOnce(new RoleError('creation_uncertain'));
  await open(api);
  roleName('Quizás creado');
  submitRoleName();
  await screen.findByText(new RoleError('creation_uncertain').message);
  roleName('Otro borrador');
  submitRoleName();
  expect(api.create).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByLabelText('Nombre del rol'), { key: 'Escape' });
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  click('Crear rol');
  expect(screen.getByLabelText('Nombre del rol')).toHaveValue('Otro borrador');
  const consent = screen.getByRole('checkbox', {
    name: 'Reconozco que puedo crear un rol duplicado',
  });
  expect(consent).not.toBeChecked();
  fireEvent.click(consent);
  submitRoleName();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
});

it('starts another acknowledged creation only after a fresh plus click and keeps equal names distinct', async () => {
  const api = roleService();
  api.list
    .mockResolvedValueOnce({ roles: [], nextCursor: null })
    .mockResolvedValueOnce({ roles: [role], nextCursor: null })
    .mockResolvedValue({ roles: [role, secondRole], nextCursor: null });
  api.create.mockResolvedValueOnce(role).mockResolvedValueOnce(secondRole);
  await open(api);
  roleName(role.name);
  submitRoleName();
  await waitFor(() => expect(roleToggles()).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeEnabled(),
  );
  roleName(role.name);
  submitRoleName();
  await waitFor(() => expect(roleToggles()).toHaveLength(2));
  expect(api.create).toHaveBeenCalledTimes(2);
});

it('keeps an acknowledged role visible after a failed follow-up read', async () => {
  const api = roleService();
  api.list
    .mockResolvedValueOnce({ roles: [], nextCursor: null })
    .mockRejectedValue(new RoleError('network_error'));
  await open(api);
  roleName(role.name);
  submitRoleName();
  await screen.findByText(new RoleError('network_error').message);
  expect(roleToggles()).toHaveLength(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});

it('loads continuation only on demand, serializes paging and retains cached rows after a transient error', async () => {
  const api = roleService();
  const pending = deferred<RolePage>();
  api.list
    .mockResolvedValueOnce({ roles: [role], nextCursor: 'opaque' })
    .mockReturnValueOnce(pending.promise);
  await open(api);
  act(() => {
    click('Cargar más roles');
    click('Cargar más roles');
  });
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.list.mock.calls[1].slice(0, 2)).toEqual([serverId, 'opaque']);
  await act(async () => pending.reject(new RoleError('network_error')));
  expect(roleToggles()).toHaveLength(1);
  expect(
    screen.getByText(new RoleError('network_error').message),
  ).toBeInTheDocument();
});

it.each(['session_expired', 'unavailable'] as const)(
  'clears protected rows after terminal creation rejection: %s',
  async (code) => {
    const api = roleService();
    api.create.mockRejectedValueOnce(new RoleError(code));
    await open(api);
    roleName('Nuevo');
    submitRoleName();
    await screen.findByText(new RoleError(code).message);
    expect(
      screen.queryByRole('button', { name: /^Miembros y permisos/ }),
    ).toBeNull();
  },
);

it.each(['server', 'adapter', 'login'] as const)(
  'retires in-flight creation on %s replacement and ignores late acknowledgement',
  async (kind) => {
    const api = roleService();
    const pending = deferred<ServerRole>();
    api.create.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    roleName('Pendiente');
    submitRoleName();
    const signal = api.create.mock.calls[0][2];
    const next = roleService();
    next.list.mockResolvedValue({ roles: [], nextCursor: null });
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
        adapter={kind === 'adapter' ? next : api}
      />,
    );
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve({ ...role, name: 'Late result' }));
    expect(screen.queryByText('Late result')).toBeNull();
  },
);
