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

// Test-first presentation contract; no production hook or mutation is mocked.
// Names label intent, while the existing adapter captures UUID and version.
const roleText = {
  normalizer: getDefaultNormalizer({ trim: false, collapseWhitespace: false }),
};
const acknowledgement =
  'Reconozco que la eliminación anterior pudo haberse completado';
const second = { ...secondRole, name: 'Second role' };

it('fences deletion during a dirty permission draft and PUT reconciliation, then targets the fresh version', async () => {
  const api = service();
  const pending = deferred<ServerRole>();
  const refresh = deferred<RolePage>();
  const updated = {
    ...role,
    version: role.version + 1,
    permissions: role.permissions.filter(
      (permission) => permission !== 'send_messages',
    ),
  };
  api.replacePermissions.mockReturnValueOnce(pending.promise);
  await open(api);
  fireEvent.click(
    catalog().getAllByRole('button', { name: /^Editar permisos/ })[0],
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Enviar mensajes' }));
  const deletionAction = () =>
    catalog().getAllByRole('button', { name: /^Eliminar rol/ })[0];
  expect(deletionAction()).toBeDisabled();
  api.list.mockReturnValueOnce(refresh.promise);
  click('Guardar permisos');
  await waitFor(() => expect(api.replacePermissions).toHaveBeenCalledTimes(1));
  fireEvent.click(deletionAction());
  expect(api.delete).not.toHaveBeenCalled();
  await act(async () => pending.resolve(updated));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(deletionAction()).toBeDisabled();
  await act(async () =>
    refresh.resolve({ roles: [updated, second], nextCursor: null }),
  );
  await waitFor(() => expect(deletionAction()).toBeEnabled());
  select();
  typeConfirmation(updated.name);
  click('Confirmar eliminación');
  await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));
  expect(api.delete.mock.calls[0][1]).toEqual({
    roleId: updated.id,
    version: updated.version,
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: `Permisos de ${updated.name}` }),
    ).toBeNull(),
  );
});

function service() {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles: [role, second], nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(role),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}
function click(label: string) {
  fireEvent.click(screen.getByRole('button', { name: label }));
}
function catalog() {
  return within(screen.getByRole('region', { name: 'Catálogo de roles' }));
}
function confirmation() {
  return screen.getByLabelText('Nombre del rol a eliminar');
}
function typeConfirmation(value: string) {
  fireEvent.change(confirmation(), { target: { value } });
}
function returnToCatalog() {
  const cancel = screen.queryByRole('button', { name: 'Cancelar eliminación' });
  if (cancel) fireEvent.click(cancel);
}
function select(index = 0) {
  const action = catalog().getAllByRole('button', { name: /^Eliminar rol / })[
    index
  ];
  action.focus();
  fireEvent.click(action);
  return action;
}
async function open(api = service()) {
  const view = render(<RolesPanel serverId={serverId} adapter={api} />);
  click('Roles');
  await catalog().findAllByText(role.name, roleText);
  return { api, view };
}
async function submit(
  api: ReturnType<typeof service>,
  target = role,
  index = 0,
) {
  select(index);
  typeConfirmation(target.name);
  click('Confirmar eliminación');
  await waitFor(() => expect(api.delete).toHaveBeenCalled());
}
function expectNoSuccess() {
  expect(screen.queryByText(/rol .*eliminado\./i)).toBeNull();
}
function replaceLogin() {
  setActiveSession({
    ...session,
    identity: {
      ...session.identity,
      sessionId: '66666666-6666-4666-8666-666666666666',
    },
  });
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web role deletion acceptance with real Shared hooks', () => {
  it.each(['button', 'Escape'] as const)(
    'cancels with %s without DELETE and restores initiating focus',
    async (method) => {
      const { api } = await open();
      const action = select();
      expect(
        screen.queryByRole('region', { name: 'Catálogo de roles' }),
      ).toBeNull();
      expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
      expect(screen.getByText(role.name, roleText)).toBeInTheDocument();
      expect(screen.getByText(/asignaciones/i)).toHaveTextContent(/permisos/i);
      expect(screen.getByRole('dialog')).toContainElement(
        document.activeElement as HTMLElement,
      );
      typeConfirmation(role.name);
      if (method === 'button') click('Cancelar eliminación');
      else fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
      // The row may be remounted after confirmation replaces panel content.
      expect(
        catalog().getByRole('button', {
          name: action.getAttribute('aria-label') || action.textContent!,
        }),
      ).toHaveFocus();
      expect(api.delete).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    },
  );

  it.each([
    '',
    'study  TEAM',
    'Study TEAM',
    'Study   TEAM',
    ' Study  TEAM',
    'Study  TEAM ',
    'Study\tTEAM',
  ])('rejects non-exact confirmation %j without DELETE', async (value) => {
    const { api } = await open();
    select();
    typeConfirmation(value);
    const confirm = screen.getByRole('button', {
      name: 'Confirmar eliminación',
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    fireEvent.keyDown(confirmation(), { key: 'Enter' });
    expect(api.delete).not.toHaveBeenCalled();
    expect(confirmation()).toHaveValue(value);
  });

  it('accepts significant internal spaces and sends only the captured UUID and observed version', async () => {
    const { api } = await open();
    await submit(api);
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: role.id, version: role.version },
      expect.any(AbortSignal),
    );
    expect(
      await screen.findByText(`Rol ${role.name} eliminado.`, roleText),
    ).toHaveAttribute('role', 'status');
    expect(catalog().queryByText(role.name, roleText)).toBeNull();
    expect(screen.getByRole('dialog')).toContainElement(
      document.activeElement as HTMLElement,
    );
    expect(document.activeElement).toBeEnabled();
    expect(
      screen.getByRole('region', { name: 'Catálogo de roles' }),
    ).toContainElement(document.activeElement as HTMLElement);
  });

  it('deletes the second of equal-named UUIDs without filtering the first', async () => {
    const api = service();
    api.list.mockResolvedValue({ roles: [role, secondRole], nextCursor: null });
    await open(api);
    await submit(api, secondRole, 1);
    await screen.findByText(`Rol ${secondRole.name} eliminado.`, roleText);
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: secondRole.id, version: secondRole.version },
      expect.any(AbortSignal),
    );
    expect(catalog().getAllByText(role.name, roleText)).toHaveLength(1);
    // A subsequent explicit action still targets the surviving equal name.
    await submit(api);
    expect(api.delete.mock.calls[1][1].roleId).toBe(role.id);
  });

  it('marks the default, explains the prerequisite, and offers deletion only for non-default rows', async () => {
    const api = service();
    api.list.mockResolvedValue({
      roles: [{ ...role, isDefault: true }, second],
      nextCursor: null,
    });
    await open(api);
    const defaultRow = catalog().getByText(role.name, roleText).closest('li')!;
    expect(defaultRow).toHaveTextContent(/por defecto/i);
    expect(
      screen.getByText(/otro rol.*por defecto|por defecto.*otro rol/i),
    ).toBeInTheDocument();
    for (const action of within(defaultRow).queryAllByRole('button', {
      name: /Eliminar/,
    }))
      expect(action).toBeDisabled();
    expect(
      catalog()
        .getAllByRole('button', { name: /^Eliminar rol / })
        .filter((button) => !(button as HTMLButtonElement).disabled),
    ).toHaveLength(1);
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('contains forward and reverse keyboard focus within the active confirmation', async () => {
    await open();
    select();
    typeConfirmation(role.name);
    const dialog = screen.getByRole('dialog');
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled)',
      ),
    ];
    expect(controls.length).toBeGreaterThanOrEqual(3);
    controls.at(-1)!.focus();
    fireEvent.keyDown(controls.at(-1)!, { key: 'Tab' });
    expect(controls[0]).toHaveFocus();
    fireEvent.keyDown(controls[0], { key: 'Tab', shiftKey: true });
    expect(controls.at(-1)).toHaveFocus();
  });

  it('serializes duplicate presses and blocks edits, close, and competing mutations through reconciliation', async () => {
    const api = service();
    const deletion = deferred<void>();
    const refresh = deferred<RolePage>();
    api.delete.mockReturnValueOnce(deletion.promise);
    api.list
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: second.id })
      .mockReturnValueOnce(refresh.promise);
    await open(api);
    select();
    typeConfirmation(role.name);
    const input = confirmation();
    const confirm = screen.getByRole('button', {
      name: 'Confirmar eliminación',
    });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute('readonly');
    expect(confirm).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Cancelar eliminación' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
    await act(async () => deletion.resolve());
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeDisabled();
    for (const action of screen.queryAllByRole('button', {
      name: /Crear|Eliminar|Actualizar|Cargar más|Cancelar/,
    }))
      expect(action).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () =>
      refresh.resolve({ roles: [second], nextCursor: null }),
    );
    expect(screen.getByRole('button', { name: 'Cerrar roles' })).toBeEnabled();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('blocks deletion actions during a competing role creation', async () => {
    const api = service();
    const creation = deferred<ServerRole>();
    api.create.mockReturnValueOnce(creation.promise);
    await open(api);
    fireEvent.change(screen.getByLabelText('Nombre del rol'), {
      target: { value: 'New role' },
    });
    click('Crear rol');
    for (const action of catalog().getAllByRole('button', {
      name: /^Eliminar rol /,
    }))
      expect(action).toBeDisabled();
    expect(api.delete).not.toHaveBeenCalled();
    await act(async () => creation.resolve({ ...second, name: 'New role' }));
  });

  it('shows safe denial and preserves the selected role for an intentional retry', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('forbidden'));
    await open(api);
    await submit(api);
    expect(
      await screen.findByText(new RoleError('forbidden').message),
    ).toHaveAttribute('role', 'alert');
    expectNoSuccess();
    returnToCatalog();
    expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(1);
    await submit(api);
    expect(api.delete).toHaveBeenCalledTimes(2);
  });

  it('does not turn an unavailable result or catalog absence into acknowledged success', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('unavailable'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValue({ roles: [], nextCursor: null });
    await open(api);
    await submit(api);
    await screen.findByText(new RoleError('unavailable').message);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expectNoSuccess();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it.each(['version_conflict', 'default_role'] as const)(
    'reconciles %s without replay and requires reviewing the fresh role',
    async (code) => {
      const api = service();
      const refreshed = deferred<RolePage>();
      api.delete.mockRejectedValueOnce(new RoleError(code));
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(refreshed.promise);
      await open(api);
      await submit(api);
      await screen.findByText(new RoleError(code).message);
      expect(api.list).toHaveBeenCalledTimes(2);
      expect(api.delete).toHaveBeenCalledTimes(1);
      const fresh = { ...role, version: 8, isDefault: code === 'default_role' };
      await act(async () =>
        refreshed.resolve({ roles: [fresh], nextCursor: null }),
      );
      expectNoSuccess();
      // A resolved read is not consent to submit a substituted revision.
      expect(api.delete).toHaveBeenCalledTimes(1);
      const staleConfirmation = screen.queryByRole('button', {
        name: 'Confirmar eliminación',
      });
      if (staleConfirmation) expect(staleConfirmation).toBeDisabled();
      returnToCatalog();
      if (code === 'default_role') {
        for (const action of catalog().queryAllByRole('button', {
          name: /^Eliminar rol /,
        }))
          expect(action).toBeDisabled();
      } else {
        select();
        expect(confirmation()).toHaveValue('');
        expect(
          screen.getByRole('button', { name: 'Confirmar eliminación' }),
        ).toBeDisabled();
        typeConfirmation(fresh.name);
        click('Confirmar eliminación');
        await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2));
        expect(api.delete.mock.calls[1][1]).toEqual({
          roleId: role.id,
          version: 8,
        });
      }
    },
  );

  it('keeps conflict retry blocked after a failed read until a fresh catalog is explicitly reviewed', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('version_conflict'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValue({
        roles: [{ ...role, version: 9 }],
        nextCursor: null,
      });
    await open(api);
    await submit(api);
    await screen.findByText(new RoleError('network_error').message);
    returnToCatalog();
    for (const action of catalog().queryAllByRole('button', {
      name: /^Eliminar rol /,
    }))
      expect(action).toBeDisabled();
    click('Actualizar roles');
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    select();
    expect(confirmation()).toHaveValue('');
    typeConfirmation(role.name);
    click('Confirmar eliminación');
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(2));
    expect(api.delete.mock.calls[1][1].version).toBe(9);
  });

  it('preserves uncertainty across renewal, read-only refresh, close/reopen, and a later denial', async () => {
    const api = service();
    api.delete
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'))
      .mockRejectedValueOnce(new RoleError('forbidden'));
    await open(api);
    await submit(api);
    await screen.findByText(new RoleError('deletion_uncertain').message);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Cerrar roles' }),
      ).toBeEnabled(),
    );
    returnToCatalog();
    click('Actualizar roles');
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    click('Cerrar roles');
    click('Roles');
    expect(
      screen.getByText(new RoleError('deletion_uncertain').message),
    ).toBeInTheDocument();
    select();
    expect(confirmation()).toHaveValue('');
    typeConfirmation(role.name);
    expect(
      screen.getByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: acknowledgement }));
    click('Confirmar eliminación');
    await screen.findByText(new RoleError('forbidden').message);
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('checkbox', { name: acknowledgement }),
    ).not.toBeChecked();
    expect(confirmation()).toHaveValue('');
    expect(
      screen.getByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeDisabled();
  });

  it('keeps uncertainty when a complete refreshed catalog no longer contains the role', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValue({ roles: [], nextCursor: null });
    await open(api);
    await submit(api);
    await screen.findByText(new RoleError('deletion_uncertain').message);
    returnToCatalog();
    click('Cerrar roles');
    click('Roles');
    expect(
      screen.getByText(new RoleError('deletion_uncertain').message),
    ).toBeInTheDocument();
    expectNoSuccess();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('retains every confirmed deletion through failed refreshes, successive deletions, and stale later pages', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: null });
    await open(api);
    await submit(api);
    await screen.findByText(new RoleError('network_error').message);
    expect(
      screen.getByText(`Rol ${role.name} eliminado.`, roleText),
    ).toBeInTheDocument();
    returnToCatalog();
    expect(catalog().queryByText(role.name, roleText)).toBeNull();
    await submit(api, second);
    await screen.findByText(`Rol ${second.name} eliminado.`);
    returnToCatalog();
    expect(catalog().queryByText(role.name, roleText)).toBeNull();
    expect(catalog().queryByText(second.name)).toBeNull();
    click('Actualizar roles');
    await screen.findByRole('button', { name: 'Cargar más roles' });
    click('Cargar más roles');
    await screen.findByText('Catálogo completo.');
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      expect.any(AbortSignal),
    );
    click('Cerrar roles');
    click('Roles');
    expect(catalog().queryByText(role.name, roleText)).toBeNull();
    expect(catalog().queryByText(second.name)).toBeNull();
    expect(api.delete).toHaveBeenCalledTimes(2);
  });

  it('filters an acknowledged create snapshot after deletion even when both follow-up reads fail', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValue(new RoleError('network_error'));
    api.create.mockResolvedValue(second);
    await open(api);
    fireEvent.change(screen.getByLabelText('Nombre del rol'), {
      target: { value: second.name },
    });
    click('Crear rol');
    await catalog().findByText(second.name);
    await screen.findByText(new RoleError('network_error').message);
    await submit(api, second, 1);
    await screen.findByText(`Rol ${second.name} eliminado.`);
    returnToCatalog();
    click('Cerrar roles');
    click('Roles');
    expect(catalog().queryByText(second.name)).toBeNull();
    expect(screen.queryByText(`Rol ${second.name} creado.`)).toBeNull();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('preserves an active name confirmation on same-login token renewal without a new catalog read', async () => {
    const { api } = await open();
    select();
    typeConfirmation(role.name);
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(confirmation()).toHaveValue(role.name);
    expect(api.list).toHaveBeenCalledTimes(1);
    click('Confirmar eliminación');
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));
  });

  it.each(['server', 'adapter', 'login'] as const)(
    'resets filtering and selection after %s replacement',
    async (scope) => {
      const { api, view } = await open();
      await submit(api);
      await screen.findByText(`Rol ${role.name} eliminado.`, roleText);
      const replacement = service();
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? replacement : api;
      nextAdapter.list.mockResolvedValue({
        roles: [
          { ...role, serverId: nextServer },
          { ...second, serverId: nextServer },
        ],
        nextCursor: null,
      });
      act(() => {
        if (scope === 'login') replaceLogin();
        else
          view.rerender(
            <RolesPanel serverId={nextServer} adapter={nextAdapter} />,
          );
      });
      click('Roles');
      await catalog().findAllByText(role.name, roleText);
      expectNoSuccess();
      select();
      expect(confirmation()).toHaveValue('');
      expect(
        screen.queryByRole('checkbox', { name: acknowledgement }),
      ).toBeNull();
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'retires a late DELETE response after %s replacement',
    async (scope) => {
      const api = service();
      const pending = deferred<void>();
      api.delete.mockReturnValueOnce(pending.promise);
      const { view } = await open(api);
      await submit(api);
      const signal = api.delete.mock.calls[0][2];
      const replacement = service();
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? replacement : api;
      nextAdapter.list.mockResolvedValue({
        roles: [{ ...role, serverId: nextServer }],
        nextCursor: null,
      });
      act(() => {
        if (scope === 'login') replaceLogin();
        else
          view.rerender(
            <RolesPanel serverId={nextServer} adapter={nextAdapter} />,
          );
      });
      click('Roles');
      await catalog().findAllByText(role.name, roleText);
      const readCount = nextAdapter.list.mock.calls.length;
      await act(async () => pending.resolve());
      expect(signal.aborted).toBe(true);
      expectNoSuccess();
      expect(catalog().getByText(role.name, roleText)).toBeInTheDocument();
      expect(nextAdapter.list).toHaveBeenCalledTimes(readCount);
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'clears an uncertain warning and typed consent after %s replacement',
    async (scope) => {
      const api = service();
      api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
      const { view } = await open(api);
      await submit(api);
      await screen.findByText(new RoleError('deletion_uncertain').message);
      returnToCatalog();
      select();
      typeConfirmation(role.name);
      fireEvent.click(screen.getByRole('checkbox', { name: acknowledgement }));
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? service() : api;
      nextAdapter.list.mockResolvedValue({
        roles: [{ ...role, serverId: nextServer }],
        nextCursor: null,
      });
      act(() => {
        if (scope === 'login') replaceLogin();
        else
          view.rerender(
            <RolesPanel serverId={nextServer} adapter={nextAdapter} />,
          );
      });
      click('Roles');
      await catalog().findAllByText(role.name, roleText);
      expect(
        screen.queryByText(new RoleError('deletion_uncertain').message),
      ).toBeNull();
      select();
      expect(confirmation()).toHaveValue('');
      expect(
        screen.queryByRole('checkbox', { name: acknowledgement }),
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Confirmar eliminación' }),
      ).toBeDisabled();
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'ignores a late reconciliation page after %s replacement',
    async (scope) => {
      const api = service();
      const refresh = deferred<RolePage>();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(refresh.promise);
      const { view } = await open(api);
      await submit(api);
      await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
      const signal = api.list.mock.calls[1][2];
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? service() : api;
      const fresh = { ...second, serverId: nextServer };
      nextAdapter.list.mockResolvedValue({ roles: [fresh], nextCursor: null });
      act(() => {
        if (scope === 'login') replaceLogin();
        else
          view.rerender(
            <RolesPanel serverId={nextServer} adapter={nextAdapter} />,
          );
      });
      click('Roles');
      await catalog().findByText(fresh.name);
      await act(async () =>
        refresh.resolve({ roles: [role], nextCursor: null }),
      );
      expect(signal.aborted).toBe(true);
      expectNoSuccess();
      expect(catalog().queryByText(role.name, roleText)).toBeNull();
      expect(catalog().getByText(fresh.name)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cerrar roles' }),
      ).toBeEnabled();
    },
  );

  it('requires a new name after cancellation and does not accept acknowledgement alone', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
    await open(api);
    select();
    typeConfirmation(role.name);
    click('Cancelar eliminación');
    select();
    expect(confirmation()).toHaveValue('');
    typeConfirmation(role.name);
    click('Confirmar eliminación');
    await screen.findByText(new RoleError('deletion_uncertain').message);
    returnToCatalog();
    select();
    expect(confirmation()).toHaveValue('');
    fireEvent.click(screen.getByRole('checkbox', { name: acknowledgement }));
    expect(
      screen.getByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeDisabled();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight DELETE on unmount and does not reconcile its late acknowledgement', async () => {
    const api = service();
    const pending = deferred<void>();
    api.delete.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    await submit(api);
    const signal = api.delete.mock.calls[0][2];
    view.unmount();
    await act(async () => pending.resolve());
    expect(signal.aborted).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(1);
  });
});
describe('Web deletion recovery regressions', () => {
  it.each(['forbidden', 'deletion_uncertain'] as const)(
    'accepts fresh consent after %s and locks duplicate retries',
    async (code) => {
      const api = service();
      api.delete.mockRejectedValueOnce(new RoleError(code));
      await open(api);
      await submit(api);
      await screen.findByText(new RoleError(code).message);
      await waitFor(() => expect(confirmation()).toHaveValue(''));
      typeConfirmation(role.name);
      expect(confirmation()).toHaveValue(role.name);
      if (code === 'deletion_uncertain') {
        expect(
          screen.getByRole('button', { name: 'Confirmar eliminación' }),
        ).toBeDisabled();
        fireEvent.click(
          screen.getByRole('checkbox', { name: acknowledgement }),
        );
      }
      const pending = deferred<void>();
      api.delete.mockReturnValueOnce(pending.promise);
      click('Confirmar eliminación');
      fireEvent.click(screen.getByRole('button', { name: /Eliminando rol/ }));
      expect(api.delete).toHaveBeenCalledTimes(2);
      await act(async () => pending.resolve());
    },
  );

  it('keeps DELETE session expiry hidden across closing and reopening until scope replacement', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('session_expired'));
    const { view } = await open(api);
    await submit(api);
    await screen.findAllByText(new RoleError('session_expired').message);
    expect(screen.queryByLabelText('Nombre del rol a eliminar')).toBeNull();
    expect(screen.queryByLabelText('Nombre del rol')).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Catálogo de roles' }),
    ).toBeNull();
    click('Cerrar roles');
    click('Roles');
    expect(
      screen.queryByRole('region', { name: 'Catálogo de roles' }),
    ).toBeNull();
    view.rerender(<RolesPanel serverId={otherServerId} adapter={api} />);
    await catalog().findByText(role.name, roleText);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it.each(['version_conflict', 'default_role'] as const)(
    'requires later-page observations after a created tail receives %s',
    async (code) => {
      const api = service();
      api.create.mockResolvedValueOnce(second);
      api.list.mockResolvedValue({ roles: [role], nextCursor: null });
      await open(api);
      fireEvent.change(screen.getByLabelText('Nombre del rol'), {
        target: { value: second.name },
      });
      click('Crear rol');
      await catalog().findByText(second.name);
      api.delete.mockRejectedValueOnce(new RoleError(code));
      api.list.mockRejectedValueOnce(new RoleError('network_error'));
      await submit(api, second, 1);
      await screen.findByText(new RoleError('network_error').message);
      expect(catalog().queryByText(second.name)).toBeNull();
      expectNoSuccess();
      expect(api.delete).toHaveBeenCalledTimes(1);
      api.list.mockResolvedValueOnce({ roles: [role], nextCursor: 'later' });
      click('Actualizar roles');
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Cargar más roles' }),
        ).toBeEnabled(),
      );
      expect(catalog().queryByText(second.name)).toBeNull();
      const fresh = {
        ...second,
        version: 8,
        isDefault: code === 'default_role',
      };
      api.list.mockResolvedValueOnce({ roles: [fresh], nextCursor: null });
      click('Cargar más roles');
      await catalog().findByText(second.name);
      expect(api.delete).toHaveBeenCalledTimes(1);
      expectNoSuccess();
      if (fresh.isDefault) {
        expect(
          catalog().queryByRole('button', {
            name: `Eliminar rol ${second.name}`,
          }),
        ).toBeNull();
      } else {
        await submit(api, fresh, 1);
        expect(api.delete.mock.calls[1][1]).toEqual({
          roleId: second.id,
          version: 8,
        });
      }
    },
  );
});
