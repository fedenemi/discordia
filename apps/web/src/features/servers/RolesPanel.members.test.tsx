import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RoleMemberPage,
} from '@discordia/shared';
import {
  accountLabel,
  emptyMembers,
  memberName,
  memberService,
  namesReader,
  thirdMember,
} from '../../../../../packages/shared/src/roles/namedRoleMembers.testFixtures';
import {
  deferred,
  member,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { RolesPanel } from './RolesPanel';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function click(label: string) {
  fireEvent.click(screen.getByRole('button', { name: label }));
}
function members() {
  return within(screen.getByRole('region', { name: 'Miembros del rol' }));
}
function memberHeading(roleName: string) {
  const exactText = `Miembros de ${roleName}`;
  const heading = members().getByRole('heading', {
    name: exactText.replace(/\s+/g, ' '),
  });
  expect(heading.textContent).toBe(exactText);
  return heading;
}
function select(index = 0) {
  const catalog = within(
    screen.getByRole('region', { name: 'Catálogo de roles' }),
  );
  const action = catalog.getAllByRole('button', { name: /^Ver miembros/ })[
    index
  ];
  fireEvent.click(action);
  return action;
}
async function open(api = memberService(), reader = namesReader()) {
  const view = render(
    <RolesPanel serverId={serverId} adapter={api} namesReader={reader} />,
  );
  click('Roles');
  await waitFor(() =>
    expect(
      screen.getByRole('region', { name: 'Catálogo de roles' }),
    ).toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(
      screen.getAllByRole('button', { name: /^Ver miembros/ }).length,
    ).toBeGreaterThan(0),
  );
  return { view, api, reader };
}
async function named() {
  await waitFor(() =>
    expect(members().getAllByText(memberName)).toHaveLength(2),
  );
}

describe('Web named role members with real Shared hooks (DIS-196)', () => {
  it('waits for explicit selection and renders duplicate display names with distinct labelled account IDs in Servers order', async () => {
    const { api, reader } = await open();
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
    const action = select();
    await named();
    expect(action).toHaveAttribute('aria-pressed', 'true');
    expect(memberHeading(role.name)).toBeInTheDocument();
    const rows = members().getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(
      within(rows[0]).getByText(accountLabel(member.userId)),
    ).toBeInTheDocument();
    expect(
      within(rows[1]).getByText(accountLabel(thirdMember.userId)),
    ).toBeInTheDocument();
    expect(api.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      role.id,
      null,
      expect.any(AbortSignal),
    );
    select(1);
    await waitFor(() =>
      expect(api.listMembers).toHaveBeenLastCalledWith(
        serverId,
        secondRole.id,
        null,
        expect.any(AbortSignal),
      ),
    );
  });

  it('shows announced member loading and reports empty only after a successful empty read', async () => {
    const api = memberService();
    const pending = deferred<RoleMemberPage>();
    api.listMembers.mockReturnValueOnce(pending.promise);
    await open(api);
    select();
    expect(members().getByRole('status')).toHaveTextContent(
      'Cargando miembros',
    );
    expect(members().queryByText(emptyMembers)).toBeNull();
    await act(async () => pending.resolve({ members: [], nextCursor: null }));
    expect(await members().findByText(emptyMembers)).toBeInTheDocument();
    expect(
      members().queryByRole('button', { name: 'Cargar más miembros' }),
    ).toBeNull();
  });

  it('keeps an initial read error distinct from empty and recovers using member refresh', async () => {
    const api = memberService();
    api.listMembers.mockRejectedValueOnce(new Error('private-upstream-detail'));
    await open(api);
    select();
    expect(await members().findByRole('alert')).toHaveTextContent(
      new RoleError('network_error').message,
    );
    expect(screen.queryByText(/private-upstream-detail/)).toBeNull();
    expect(members().queryByText(emptyMembers)).toBeNull();
    click('Actualizar miembros');
    await named();
  });

  it('pages only on demand, prevents duplicate continuations, and announces partial and complete listing', async () => {
    const api = memberService();
    const more = deferred<RoleMemberPage>();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockReturnValueOnce(more.promise);
    await open(api);
    select();
    expect(
      await members().findByText('Lista parcial de miembros.'),
    ).toBeInTheDocument();
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    click('Cargar más miembros');
    const busy = members().getByRole('button', {
      name: /Cargando más miembros/,
    });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    await act(async () =>
      more.resolve({ members: [thirdMember], nextCursor: null }),
    );
    await named();
    expect(
      members().getByText('Lista completa de miembros.'),
    ).toBeInTheDocument();
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      member.membershipId,
      expect.any(AbortSignal),
    );
  });

  it.each(['network_error', 'service_unavailable'] as const)(
    'retains named stale rows after %s and replaces them on refresh',
    async (code) => {
      const { api } = await open();
      select();
      await named();
      api.listMembers
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({ members: [], nextCursor: null });
      click('Actualizar miembros');
      expect(await members().findByRole('alert')).toHaveTextContent(
        new RoleError(code).message,
      );
      expect(
        members().getByText('Miembros desactualizados.'),
      ).toBeInTheDocument();
      await named();
      expect(members().queryByText(emptyMembers)).toBeNull();
      click('Actualizar miembros');
      expect(await members().findByText(emptyMembers)).toBeInTheDocument();
      expect(members().queryByText(memberName)).toBeNull();
    },
  );

  it.each(
    (['forbidden', 'unavailable', 'session_expired'] as const).flatMap((code) =>
      (['refresh', 'continuation'] as const).map(
        (operation) => [code, operation] as const,
      ),
    ),
  )(
    'clears protected member rows after %s on %s and preserves safe feedback',
    async (code, operation) => {
      const api = memberService();
      if (operation === 'continuation')
        api.listMembers.mockResolvedValueOnce({
          members: [member, thirdMember],
          nextCursor: thirdMember.membershipId,
        });
      await open(api);
      select();
      await named();
      api.listMembers.mockRejectedValueOnce(new RoleError(code));
      click(
        operation === 'refresh' ? 'Actualizar miembros' : 'Cargar más miembros',
      );
      expect(
        await screen.findByText(new RoleError(code).message),
      ).toBeInTheDocument();
      expect(screen.queryByText(accountLabel(member.userId))).toBeNull();
      expect(screen.queryByText(accountLabel(thirdMember.userId))).toBeNull();
      expect(screen.queryByText(emptyMembers)).toBeNull();
    },
  );

  it('keeps observations on invalid cursor, stops paging, and refreshes from page one', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'));
    await open(api);
    select();
    await members().findByText(memberName);
    click('Cargar más miembros');
    expect(await members().findByRole('alert')).toHaveTextContent(
      new RoleError('invalid_cursor').message,
    );
    expect(
      members().getByText(accountLabel(member.userId)),
    ).toBeInTheDocument();
    expect(
      members().queryByRole('button', { name: 'Cargar más miembros' }),
    ).toBeNull();
    click('Actualizar miembros');
    await named();
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      null,
      expect.any(AbortSignal),
    );
  });

  it.each(['omission', 'failure'] as const)(
    'preserves rows on name %s and offers a separate name retry without reloading assignments',
    async (mode) => {
      const reader = namesReader();
      if (mode === 'omission')
        reader.mockResolvedValueOnce(new Map([[member.userId, 'Known']]));
      else reader.mockRejectedValueOnce(new Error('private-name-provider'));
      const { api } = await open(memberService(), reader);
      select();
      expect(
        (await members().findAllByText('Nombre no disponible')).length,
      ).toBeGreaterThan(0);
      expect(
        members().getByText(accountLabel(thirdMember.userId)),
      ).toBeInTheDocument();
      expect(screen.queryByText(/private-name-provider/)).toBeNull();
      click('Reintentar nombres');
      await waitFor(() =>
        expect(members().queryByText('Nombre no disponible')).toBeNull(),
      );
      expect(api.listMembers).toHaveBeenCalledTimes(1);
      expect(reader).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps selection through catalog continuation and a first-page refresh that omits the selected role', async () => {
    const api = memberService();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id });
    const { reader } = await open(api);
    select();
    await named();
    click('Cargar más roles');
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: /^Ver miembros/ }),
      ).toHaveLength(2),
    );
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    select(1);
    await waitFor(() => expect(api.listMembers).toHaveBeenCalledTimes(2));
    await named();
    click('Actualizar roles');
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: /^Ver miembros/ }),
      ).toHaveLength(1),
    );
    expect(memberHeading(secondRole.name)).toBeInTheDocument();
    await named();
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it.each(['members', 'names'] as const)(
    'cancels pending %s on close, restores focus, and reopens with no member selection while preserving the draft',
    async (stage) => {
      const api = memberService();
      const reader = namesReader();
      const lateMembers = deferred<RoleMemberPage>();
      const lateNames = deferred<ReadonlyMap<string, string>>();
      if (stage === 'members')
        api.listMembers.mockReturnValueOnce(lateMembers.promise);
      else reader.mockReturnValueOnce(lateNames.promise);
      await open(api, reader);
      fireEvent.change(screen.getByLabelText('Nombre del rol'), {
        target: { value: 'Retain draft' },
      });
      select();
      await waitFor(() =>
        expect(
          stage === 'members' ? api.listMembers : reader,
        ).toHaveBeenCalledTimes(1),
      );
      click('Cerrar roles');
      expect(screen.getByRole('button', { name: 'Roles' })).toHaveFocus();
      const signal =
        stage === 'members'
          ? api.listMembers.mock.calls[0][3]
          : reader.mock.calls[0][1];
      expect(signal.aborted).toBe(true);
      await act(async () => {
        lateMembers.resolve({ members: [member], nextCursor: null });
        lateNames.resolve(new Map([[member.userId, 'Retired']]));
      });
      click('Roles');
      expect(
        screen.queryByRole('region', { name: 'Miembros del rol' }),
      ).toBeNull();
      expect(screen.getByLabelText('Nombre del rol')).toHaveValue(
        'Retain draft',
      );
      expect(api.listMembers).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Retired')).toBeNull();
      select();
      await named();
      expect(api.listMembers).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the uncertain-create guard through member selection and close/reopen', async () => {
    const api = memberService();
    api.create.mockRejectedValueOnce(new RoleError('creation_uncertain'));
    await open(api);
    fireEvent.change(screen.getByLabelText('Nombre del rol'), {
      target: { value: 'Uncertain draft' },
    });
    click('Crear rol');
    await screen.findByRole('checkbox', { name: /Reconozco/ });
    select();
    await named();
    click('Cerrar roles');
    click('Roles');
    expect(screen.getByRole('button', { name: 'Crear rol' })).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: /Reconozco/ }),
    ).not.toBeChecked();
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it.each(['server', 'login', 'user', 'logout'] as const)(
    'clears selection and cancels names on %s replacement',
    async (change) => {
      const reader = namesReader();
      const late = deferred<ReadonlyMap<string, string>>();
      reader.mockReturnValueOnce(late.promise);
      const { view, api } = await open(memberService(), reader);
      select();
      await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
      act(() => {
        if (change === 'server')
          view.rerender(
            <RolesPanel
              serverId={otherServerId}
              adapter={api}
              namesReader={reader}
            />,
          );
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'login'
                ? { sessionId: 'new-login' }
                : { userId: 'new-user' }),
            },
          });
      });
      expect(reader.mock.calls[0][1].aborted).toBe(true);
      await act(async () =>
        late.resolve(new Map([[member.userId, 'Retired']])),
      );
      expect(screen.queryByText('Retired')).toBeNull();
      expect(screen.queryByText(accountLabel(member.userId))).toBeNull();
      expect(api.listMembers).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves selected members on same-login token renewal', async () => {
    const { api, reader } = await open();
    select();
    await named();
    act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    await named();
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it.each(['members', 'names'] as const)(
    'retires pending %s when another equal-named role is selected',
    async (stage) => {
      const api = memberService();
      const reader = namesReader();
      const oldMembers = deferred<RoleMemberPage>();
      const oldNames = deferred<ReadonlyMap<string, string>>();
      if (stage === 'members')
        api.listMembers.mockReturnValueOnce(oldMembers.promise);
      else reader.mockReturnValueOnce(oldNames.promise);
      await open(api, reader);
      select();
      await waitFor(() =>
        expect(
          stage === 'members' ? api.listMembers : reader,
        ).toHaveBeenCalledTimes(1),
      );
      select(1);
      await named();
      expect(api.listMembers).toHaveBeenLastCalledWith(
        serverId,
        secondRole.id,
        null,
        expect.any(AbortSignal),
      );
      expect(
        stage === 'members'
          ? api.listMembers.mock.calls[0][3].aborted
          : reader.mock.calls[0][1].aborted,
      ).toBe(true);
      await act(async () => {
        oldMembers.resolve({ members: [], nextCursor: null });
        oldNames.resolve(new Map([[member.userId, 'Retired']]));
      });
      await named();
      expect(members().queryByText('Retired')).toBeNull();
      expect(members().queryByText(emptyMembers)).toBeNull();
    },
  );

  it('keeps member actions inside the dialog keyboard loop and supports Escape cleanup', async () => {
    await open();
    const action = select();
    await named();
    action.focus();
    expect(action).toHaveFocus();
    const dialog = screen.getByRole('dialog');
    const controls = dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled)',
    );
    controls[controls.length - 1].focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(controls[0]).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(controls[controls.length - 1]).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Roles' })).toHaveFocus();
  });
});
