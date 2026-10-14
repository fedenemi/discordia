import {
  act,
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
  RoleError,
  setActiveSession,
  type RolePage,
  type RoleMembersAdapter,
  type RolesAdapter,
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
import { RolesPanel } from './RolesPanel';

// User-authored internal spaces are significant role-name data, not UI whitespace.
const roleText = {
  normalizer: getDefaultNormalizer({ trim: false, collapseWhitespace: false }),
};

function service() {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles: [], nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(role),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function name(value: string) {
  fireEvent.change(screen.getByLabelText('Nombre del rol'), {
    target: { value },
  });
}
function catalog() {
  return within(screen.getByRole('region', { name: 'Catálogo de roles' }));
}
async function open(api = service()) {
  const view = render(<RolesPanel serverId={serverId} adapter={api} />);
  click('Roles');
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  return { api, view };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web role catalog and creation with real Shared hooks', () => {
  it('opens and closes using named controls and exposes an empty catalog', async () => {
    const { api } = await open();
    expect(
      await screen.findByText('Todavía no hay roles.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre del rol')).toBeInTheDocument();
    expect(screen.getByText(/permisos/i)).toBeInTheDocument();
    click('Cerrar roles');
    expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
    click('Roles');
    expect(screen.getByLabelText('Nombre del rol')).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(1);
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
    'associates invalid-name feedback with the field and sends no POST (%j)',
    async (value) => {
      const { api } = await open();
      name(value);
      click('Crear rol');
      const input = screen.getByLabelText('Nombre del rol');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      const feedback = input.getAttribute('aria-describedby');
      expect(feedback).toBeTruthy();
      const descriptions = feedback!
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
      expect(descriptions).toMatch(/Ingresá|100|control|separadores/);
      expect(api.create).not.toHaveBeenCalled();
    },
  );

  it.each(['  Study  TEAM  ', '😀'.repeat(100)])(
    'normalizes outer ASCII spaces and accepts the code-point boundary (%s)',
    async (value) => {
      const { api } = await open();
      name(value);
      click('Crear rol');
      await waitFor(() =>
        expect(api.create).toHaveBeenCalledExactlyOnceWith(
          serverId,
          { name: value.trim() },
          expect.any(AbortSignal),
        ),
      );
      expect(screen.getByLabelText('Nombre del rol')).not.toHaveAttribute(
        'maxlength',
      );
    },
  );

  it('shows pending, prevents duplicate same-turn submits, and disables close until confirmation', async () => {
    const api = service();
    const pending = deferred<ServerRole>();
    api.create.mockReturnValueOnce(pending.promise);
    await open(api);
    name('Study  TEAM');
    const submit = screen.getByRole('button', { name: 'Crear rol' });
    act(() => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Creando rol…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
    await act(async () => pending.resolve(role));
    expect(await catalog().findByText(role.name, roleText)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Crear otro rol' }),
    ).toBeEnabled();
  });

  it('shows authoritative permission denial to a member, retains the draft, and permits a deliberate retry', async () => {
    const api = service();
    api.create.mockRejectedValueOnce(new RoleError('forbidden'));
    await open(api);
    name('Member');
    click('Crear rol');
    expect(
      await screen.findByText(new RoleError('forbidden').message),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre del rol')).toHaveValue('Member');
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeEnabled();
    click('Crear rol');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  });

  it('retains uncertainty across refresh, edits, collapse, and a later definitive rejection', async () => {
    const api = service();
    api.create
      .mockRejectedValueOnce(new RoleError('creation_uncertain'))
      .mockRejectedValueOnce(new RoleError('forbidden'));
    await open(api);
    name('Maybe committed');
    click('Crear rol');
    await screen.findByText(new RoleError('creation_uncertain').message);
    click('Actualizar roles');
    name('New draft');
    click('Cerrar roles');
    click('Roles');
    expect(screen.getByLabelText('Nombre del rol')).toHaveValue('New draft');
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeDisabled();
    const acknowledgement = screen.getByRole('checkbox', {
      name: 'Reconozco que puedo crear un rol duplicado',
    });
    expect(acknowledgement).not.toBeChecked();
    fireEvent.click(acknowledgement);
    expect(acknowledgement).toBeChecked();
    click('Crear rol');
    await screen.findByText(new RoleError('forbidden').message);
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('checkbox', {
        name: 'Reconozco que puedo crear un rol duplicado',
      }),
    ).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeDisabled();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Reconozco que puedo crear un rol duplicado',
      }),
    );
    click('Crear rol');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(3));
  });

  it('allows equal names with distinct UUIDs after an explicit new creation', async () => {
    const api = service();
    api.create.mockResolvedValueOnce(role).mockResolvedValueOnce(secondRole);
    api.list
      .mockResolvedValueOnce({ roles: [], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role, secondRole], nextCursor: null });
    await open(api);
    name(role.name);
    click('Crear rol');
    await catalog().findByText(role.name, roleText);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    click('Crear otro rol');
    name(role.name);
    click('Crear rol');
    await waitFor(() =>
      expect(catalog().getAllByText(role.name, roleText)).toHaveLength(2),
    );
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it.each(['session_expired', 'unavailable'] as const)(
    'hides stale catalog after terminal create rejection (%s)',
    async (code) => {
      const api = service();
      api.list.mockResolvedValue({ roles: [role], nextCursor: null });
      api.create.mockRejectedValue(new RoleError(code));
      await open(api);
      await catalog().findByText(role.name, roleText);
      name('New role');
      click('Crear rol');
      await screen.findByText(new RoleError(code).message);
      expect(screen.queryByText(role.name, roleText)).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Crear otro rol' }),
      ).toBeNull();
    },
  );

  it('keeps a confirmed create locked and visible when refresh fails, until Create another', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [], nextCursor: null })
      .mockRejectedValue(new RoleError('network_error'));
    await open(api);
    name('Study  TEAM');
    click('Crear rol');
    expect(await catalog().findByText(role.name, roleText)).toBeInTheDocument();
    await screen.findByText(new RoleError('network_error').message);
    await act(async () => {
      click('Actualizar roles');
    });
    click('Cerrar roles');
    click('Roles');
    expect(screen.queryByRole('button', { name: 'Crear rol' })).toBeNull();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    click('Crear otro rol');
    expect(screen.getByLabelText('Nombre del rol')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeEnabled();
  });

  it('shows a confirmed tail beyond page one once, keeps the backend cursor, and loads one page per action', async () => {
    const api = service();
    const first = Array.from({ length: 50 }, (_, i) => ({
      ...role,
      id: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: `Role ${i}`,
      hierarchyPosition: i,
    }));
    const tail = {
      ...secondRole,
      name: 'Confirmed tail',
      hierarchyPosition: 80,
    };
    api.create.mockResolvedValue(tail);
    api.list
      .mockResolvedValueOnce({ roles: first, nextCursor: first[49].id })
      .mockResolvedValueOnce({ roles: first, nextCursor: first[49].id })
      .mockResolvedValueOnce({ roles: [tail], nextCursor: null });
    await open(api);
    expect(await screen.findByText('Catálogo parcial.')).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(1);
    name(tail.name);
    click('Crear rol');
    await catalog().findByText(tail.name);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(catalog().getAllByRole('listitem')).toHaveLength(51);
    expect(catalog().getAllByRole('listitem').at(-1)).toHaveTextContent(
      tail.name,
    );
    click('Cargar más roles');
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      first[49].id,
      expect.any(AbortSignal),
    );
    expect(catalog().getAllByText(tail.name)).toHaveLength(1);
    expect(catalog().getAllByRole('listitem')).toHaveLength(51);
    expect(await screen.findByText('Catálogo completo.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
  });

  it('shows loading and locks duplicate paging, retains partial rows after a transient error, and refreshes from page one', async () => {
    const api = service();
    const initial = deferred<RolePage>();
    const more = deferred<RolePage>();
    api.list
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(more.promise)
      .mockResolvedValue({ roles: [], nextCursor: null });
    await open(api);
    expect(screen.getByText('Cargando roles…')).toBeInTheDocument();
    await act(async () =>
      initial.resolve({ roles: [role], nextCursor: role.id }),
    );
    const load = screen.getByRole('button', { name: 'Cargar más roles' });
    act(() => {
      fireEvent.click(load);
      fireEvent.click(load);
    });
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('button', { name: 'Cargando más roles…' }),
    ).toBeDisabled();
    await act(async () => more.reject(new RoleError('service_unavailable')));
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    expect(
      screen.getByText(new RoleError('service_unavailable').message),
    ).toBeInTheDocument();
    click('Actualizar roles');
    await screen.findByText('Todavía no hay roles.');
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
  });

  it('keeps cached roles partial through invalid cursor and pending/failed refresh until successful recovery pages', async () => {
    const api = service();
    const failedRefresh = deferred<RolePage>();
    const recoveredRefresh = deferred<RolePage>();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'))
      .mockReturnValueOnce(failedRefresh.promise)
      .mockReturnValueOnce(recoveredRefresh.promise)
      .mockResolvedValueOnce({ roles: [], nextCursor: null });
    await open(api);
    click('Cargar más roles');
    await screen.findByText(new RoleError('invalid_cursor').message);
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
    click('Actualizar roles');
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    expect(screen.getByText('Cargando roles…')).toBeInTheDocument();
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    expect(screen.getByText('Catálogo parcial.')).toBeInTheDocument();
    expect(screen.queryByText('Catálogo completo.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(screen.getByText('Catálogo parcial.')).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(3);
    await act(async () => failedRefresh.reject(new RoleError('network_error')));
    await screen.findByText(new RoleError('network_error').message);
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    expect(screen.getByText('Catálogo parcial.')).toBeInTheDocument();
    expect(screen.queryByText('Catálogo completo.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
    click('Actualizar roles');
    await act(async () =>
      recoveredRefresh.resolve({
        roles: [secondRole],
        nextCursor: secondRole.id,
      }),
    );
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(
      await screen.findByRole('button', { name: 'Cargar más roles' }),
    ).toBeEnabled();
    expect(screen.getByText('Catálogo parcial.')).toBeInTheDocument();
    click('Cargar más roles');
    await screen.findByText('Catálogo completo.');
    expect(screen.queryByText('Catálogo parcial.')).toBeNull();
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      secondRole.id,
      expect.any(AbortSignal),
    );
    expect(api.list).toHaveBeenCalledTimes(5);
  });

  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'hides catalog and confirmed rows after a terminal read (%s)',
    async (code) => {
      const api = service();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockRejectedValue(new RoleError(code));
      api.create.mockResolvedValue({
        ...secondRole,
        name: 'Acknowledged role',
      });
      await open(api);
      name('Acknowledged role');
      click('Crear rol');
      await catalog().findByText('Acknowledged role');
      await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
      click('Actualizar roles');
      await screen.findByText(new RoleError(code).message);
      expect(screen.queryByText('Acknowledged role')).toBeNull();
      expect(screen.queryByText(role.name, roleText)).toBeNull();
      expect(api.create).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['server', 'login'] as const)(
    'preserves cached completeness on token renewal and clears it while %s replacement loads',
    async (change) => {
      const api = service();
      const replacement = deferred<RolePage>();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(replacement.promise);
      const { view } = await open(api);
      await catalog().findByText(role.name, roleText);
      name('Retain draft');
      act(() =>
        setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
      );
      expect(screen.getByLabelText('Nombre del rol')).toHaveValue(
        'Retain draft',
      );
      expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
      expect(screen.getByText('Catálogo completo.')).toBeInTheDocument();
      expect(api.list).toHaveBeenCalledTimes(1);
      act(() => {
        if (change === 'server')
          view.rerender(<RolesPanel serverId={otherServerId} adapter={api} />);
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              sessionId: '66666666-6666-4666-8666-666666666666',
            },
          });
      });
      if (screen.queryByRole('button', { name: 'Roles' })) click('Roles');
      expect(screen.getByLabelText('Nombre del rol')).toHaveValue('');
      expect(screen.queryByText(role.name, roleText)).toBeNull();
      expect(screen.queryByText('Catálogo completo.')).toBeNull();
      expect(screen.queryByText('Catálogo parcial.')).toBeNull();
      await act(async () =>
        replacement.resolve({ roles: [secondRole], nextCursor: secondRole.id }),
      );
      expect(screen.getByText('Catálogo parcial.')).toBeInTheDocument();
      expect(screen.queryByText('Catálogo completo.')).toBeNull();
    },
  );

  it.each(['server', 'login'] as const)(
    'retires late reads and creates when the %s scope is replaced',
    async (scope) => {
      const api = service();
      const pendingRead = deferred<RolePage>();
      const pendingCreate = deferred<ServerRole>();
      api.list
        .mockReturnValueOnce(pendingRead.promise)
        .mockResolvedValue({ roles: [], nextCursor: null });
      api.create.mockReturnValueOnce(pendingCreate.promise);
      const { view } = await open(api);
      name('Old draft');
      click('Crear rol');
      const readSignal = api.list.mock.calls[0][2];
      const createSignal = api.create.mock.calls[0][2];
      if (scope === 'server')
        view.rerender(<RolesPanel serverId={otherServerId} adapter={api} />);
      else
        act(() =>
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              userId: '77777777-7777-4777-8777-777777777777',
            },
          }),
        );
      if (screen.queryByRole('button', { name: 'Roles' })) click('Roles');
      await act(async () => {
        pendingRead.resolve({ roles: [role], nextCursor: null });
        pendingCreate.resolve(role);
      });
      expect(readSignal.aborted).toBe(true);
      expect(createSignal.aborted).toBe(true);
      expect(screen.getByLabelText('Nombre del rol')).toHaveValue('');
      expect(screen.queryByText(role.name, roleText)).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Crear otro rol' }),
      ).toBeNull();
      expect(api.list).toHaveBeenCalledTimes(2);
    },
  );
});
