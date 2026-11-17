import type { ReactNode } from 'react';
import { LiveGatewayProvider } from '@discordia/shared';
import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
import { ToastProvider } from '../../components/ui/ActionToast';
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  RoleError,
  type RolePage,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import {
  deferred,
  defaultRole,
  secondRole,
  selectedDefault,
  role,
  serverId,
  otherServerId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { DefaultRolePanel } from './DefaultRolePanel';

function adapter(): RolesAdapter {
  return {
    list: vi.fn().mockResolvedValue({
      roles: [defaultRole, secondRole],
      nextCursor: null,
    }),
    create: vi.fn(),
    replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
    selectDefault: vi.fn().mockResolvedValue(selectedDefault),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
  };
}
/** A session socket the test can use to announce a change or ask for a re-read. */
let live = fakeLiveGateway();
function LiveWrapper({ children }: { children: ReactNode }) {
  return (
    <LiveGatewayProvider gateway={live.gateway}>{children}</LiveGatewayProvider>
  );
}

const saveName = 'Guardar rol predeterminado';
const refreshName = 'Reintentar roles';
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function choose(id = secondRole.id) {
  fireEvent.change(
    screen.getByRole('combobox', { name: 'Rol para futuros ingresos' }),
    { target: { value: id } },
  );
}
async function loaded(api = adapter()) {
  const view = render(<DefaultRolePanel serverId={serverId} adapter={api} />);
  await screen.findByRole('option', { name: /posición 2/ });
  return { api, ...view };
}
function current() {
  return screen.getByText(/Rol predeterminado actual:/);
}
beforeEach(() => {
  live = fakeLiveGateway();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

describe('Web default-role presentation with the real shared hook (DIS-188)', () => {
  it('identifies the observed default, explains future joins and latest reads, and offers no deletion', async () => {
    const { api } = await loaded();
    expect(current()).toHaveTextContent(defaultRole.name, {
      normalizeWhitespace: false,
    });
    expect(current()).toHaveTextContent(/posición 1/);
    expect(screen.getByText(/aplica.*futuros ingresos/i)).toBeInTheDocument();
    expect(
      screen.getByText(/no.*(reasigna|cambia).*miembros existentes/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/últimas lecturas/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /eliminar|borrar/i }),
    ).toBeNull();
    expect(screen.queryByRole('link', { name: /eliminar|borrar/i })).toBeNull();
    expect(api.create).not.toHaveBeenCalled();
    expect(
      screen.getByRole('combobox', { name: 'Rol para futuros ingresos' }),
    ).toHaveValue('');
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
  });

  it('uses a labeled native select, disambiguates equal names and sends only the explicitly saved ID', async () => {
    const { api } = await loaded();
    const select = screen.getByRole('combobox', {
      name: 'Rol para futuros ingresos',
    });
    expect(select.tagName).toBe('SELECT');
    expect(screen.getByRole('option', { name: /posición 1/ })).toHaveValue(
      defaultRole.id,
    );
    expect(screen.getByRole('option', { name: /posición 2/ })).toHaveValue(
      secondRole.id,
    );
    select.focus();
    expect(select).toHaveFocus();
    choose();
    expect(api.selectDefault).not.toHaveBeenCalled();
    click(saveName);
    await waitFor(() =>
      expect(api.selectDefault).toHaveBeenCalledExactlyOnceWith(
        serverId,
        { roleId: secondRole.id },
        expect.any(AbortSignal),
      ),
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it('shows loading without a fabricated default and then an honest empty, unresolved result', async () => {
    const api = adapter();
    const read = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(read.promise);
    render(<DefaultRolePanel serverId={serverId} adapter={api} />);
    expect(
      screen
        .getAllByRole('status')
        .some((node) => /Cargando roles/i.test(node.textContent ?? '')),
    ).toBe(true);
    expect(screen.queryByText(/Rol predeterminado actual:/)).toBeNull();
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
    await act(async () => read.resolve({ roles: [], nextCursor: null }));
    expect(
      screen.getByText(/No hay roles en las páginas cargadas/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No se pudo establecer el rol predeterminado actual/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no existe.*predeterminado/i)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
    // Nothing failed, so no retry is offered; the list follows role events.
    expect(screen.queryByRole('button', { name: refreshName })).toBeNull();
    act(() => live.resync());
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it('loads one page only per explicit continuation and disables duplicate paging while pending', async () => {
    const api = adapter();
    const next = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: secondRole.id })
      .mockReturnValueOnce(next.promise);
    await loaded(api);
    expect(
      screen.getByText(/No se pudo establecer el rol predeterminado actual/i),
    ).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(1);
    click('Cargar más roles');
    expect(
      screen.getByRole('button', { name: 'Cargar más roles' }),
    ).toBeDisabled();
    click('Cargar más roles');
    expect(api.list).toHaveBeenNthCalledWith(
      2,
      serverId,
      secondRole.id,
      expect.any(AbortSignal),
    );
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () =>
      next.resolve({ roles: [defaultRole], nextCursor: null }),
    );
    expect(current()).toHaveTextContent(/posición 1/);
    expect(
      screen.queryByRole('button', { name: 'Cargar más roles' }),
    ).toBeNull();
    act(() => live.resync());
    await waitFor(() =>
      expect(api.list).toHaveBeenNthCalledWith(
        3,
        serverId,
        null,
        expect.any(AbortSignal),
      ),
    );
  });

  it('locks repeated saves and choices while pending, then separates acknowledgement from the refreshed marker', async () => {
    const api = adapter();
    const command = deferred<ServerRole>();
    const read = deferred<RolePage>();
    vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: null,
      })
      .mockReturnValueOnce(read.promise);
    await loaded(api);
    choose();
    click(saveName);
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
    expect(
      screen.getByRole('combobox', { name: 'Rol para futuros ingresos' }),
    ).toBeDisabled();
    click(saveName);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
    await act(async () => command.resolve(selectedDefault));
    expect(await screen.findByText(/Cambio confirmado:/)).toHaveTextContent(
      /posición 2/,
    );
    expect(
      screen
        .getAllByRole('status')
        .some((node) => node.textContent?.includes('Cambio confirmado:')),
    ).toBe(true);
    expect(screen.queryByText(/Rol predeterminado actual:/)).toBeNull();
    await act(async () =>
      read.resolve({ roles: [role, selectedDefault], nextCursor: null }),
    );
    expect(current()).toHaveTextContent(/posición 2/);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it('preserves an acknowledged save after follow-up read failure and retries only the read', async () => {
    const api = adapter();
    const failure = new RoleError('network_error');
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: null,
      })
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ roles: [role, selectedDefault], nextCursor: null });
    await loaded(api);
    choose();
    await act(async () => click(saveName));
    await screen.findByText(failure.message);
    expect(await screen.findByText(/Cambio confirmado:/)).toHaveTextContent(
      /posición 2/,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(failure.message);
    expect(screen.queryByText(/Rol predeterminado actual:/)).toBeNull();
    click(refreshName);
    await waitFor(() => expect(current()).toHaveTextContent(/posición 2/));
    expect(screen.queryByText(failure.message)).toBeNull();
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it('explains an uncertain dispatched save and blocks resubmission until explicit reconciliation observes a marker', async () => {
    const api = adapter();
    vi.mocked(api.selectDefault).mockRejectedValueOnce(
      new RoleError('default_selection_uncertain'),
    );
    await loaded(api);
    choose();
    click(saveName);
    await screen.findByText(
      new RoleError('default_selection_uncertain').message,
    );
    expect(screen.getByText(/puede haberse aplicado/i)).toBeInTheDocument();
    expect(screen.queryByText(/Cambio confirmado:/)).toBeNull();
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
    click(saveName);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: secondRole.id })
      .mockResolvedValueOnce({ roles: [selectedDefault], nextCursor: null });
    click(refreshName);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
    click('Cargar más roles');
    await waitFor(() => expect(current()).toHaveTextContent(/posición 2/));
    choose(secondRole.id);
    expect(screen.getByRole('button', { name: saveName })).toBeEnabled();
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it.each(['forbidden', 'network_error', 'service_unavailable'] as const)(
    'presents safe %s catalog feedback and an explicit read recovery',
    async (code) => {
      const api = adapter();
      const failure = new RoleError(code);
      vi.mocked(api.list).mockRejectedValueOnce(failure);
      render(<DefaultRolePanel serverId={serverId} adapter={api} />);
      await screen.findByText(failure.message);
      expect(screen.getByRole('alert')).toHaveTextContent(failure.message);
      expect(screen.queryByText(/Cambio confirmado:/)).toBeNull();
      click(refreshName);
      await screen.findByRole('option', { name: /posición 2/ });
      expect(api.selectDefault).not.toHaveBeenCalled();
    },
  );

  it.each(['forbidden', 'invalid_selection', 'service_unavailable'] as const)(
    'retains the draft after a definitive %s mutation rejection without false success',
    async (code) => {
      const api = adapter();
      const failure = new RoleError(code);
      vi.mocked(api.selectDefault).mockRejectedValueOnce(failure);
      await loaded(api);
      choose();
      click(saveName);
      await screen.findByText(failure.message);
      expect(screen.getByRole('alert')).toHaveTextContent(failure.message);
      expect(screen.queryByText(/Cambio confirmado:/)).toBeNull();
      expect(
        screen.getByRole('combobox', { name: 'Rol para futuros ingresos' }),
      ).toHaveValue(secondRole.id);
      expect(screen.getByRole('button', { name: saveName })).toBeEnabled();
      expect(api.list).toHaveBeenCalledTimes(1);
      click(saveName);
      await screen.findByText(/Cambio confirmado:/);
      expect(api.selectDefault).toHaveBeenCalledTimes(2);
    },
  );

  it('never renders raw unexpected catalog details', async () => {
    const api = adapter();
    vi.mocked(api.list).mockRejectedValueOnce(
      new Error('private-upstream-detail'),
    );
    render(<DefaultRolePanel serverId={serverId} adapter={api} />);
    await screen.findByText(new RoleError('network_error').message);
    expect(screen.queryByText(/private-upstream-detail/)).toBeNull();
  });

  it.each(
    (['server', 'login'] as const).flatMap((change) =>
      (['success', 'failure'] as const).map((completion) => ({
        change,
        completion,
      })),
    ),
  )(
    'retires pending mutation on $change replacement and ignores late $completion',
    async ({ change, completion }) => {
      const api = adapter();
      const old = deferred<ServerRole>();
      vi.mocked(api.selectDefault).mockReturnValueOnce(old.promise);
      const view = await loaded(api);
      choose();
      click(saveName);
      const next = {
        ...secondRole,
        serverId: change === 'server' ? otherServerId : serverId,
        name: 'New scope',
      };
      vi.mocked(api.list).mockResolvedValue({
        roles: [next],
        nextCursor: null,
      });
      act(() => {
        if (change === 'server')
          view.rerender(
            <DefaultRolePanel serverId={otherServerId} adapter={api} />,
          );
        else
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement-login' },
          });
      });
      await screen.findByRole('option', { name: /New scope/ });
      expect(vi.mocked(api.selectDefault).mock.calls[0][2].aborted).toBe(true);
      expect(
        screen.getByRole('combobox', { name: 'Rol para futuros ingresos' }),
      ).toHaveValue('');
      await act(async () => {
        if (completion === 'success') old.resolve(selectedDefault);
        else old.reject(new RoleError('default_selection_uncertain'));
      });
      expect(screen.queryByText(/Cambio confirmado:/)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/posición 1/)).toBeNull();
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
    },
  );

  it('aborts a retired read on unmount and reopening makes a fresh read', async () => {
    const api = adapter();
    const retired = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(retired.promise);
    const view = render(<DefaultRolePanel serverId={serverId} adapter={api} />);
    view.unmount();
    expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
    await loaded(api);
    await act(async () =>
      retired.resolve({ roles: [selectedDefault], nextCursor: null }),
    );
    expect(current()).toHaveTextContent(/posición 1/);
    expect(api.list).toHaveBeenCalledTimes(2);
  });
});

function render(ui: Parameters<typeof renderBase>[0]) {
  return renderBase(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <LiveWrapper>
        <ToastProvider>{children}</ToastProvider>
      </LiveWrapper>
    ),
  });
}
