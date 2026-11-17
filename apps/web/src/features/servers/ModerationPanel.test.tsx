import type { ReactNode } from 'react';
import { LiveGatewayProvider } from '@discordia/shared';
import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  ModerationError,
} from '@discordia/shared';
import {
  adapterFixture,
  page,
  serverId,
  session,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { ModerationPanel } from './ModerationPanel';

const refresh = vi.fn();
beforeEach(() => {
  setActiveSession(session);
  refresh.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
async function open(adapter = adapterFixture()) {
  const view = render(
    <ModerationPanel
      serverId={serverId}
      adapter={adapter}
      enabled
      refreshNavigation={refresh}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }));
  return { ...view, adapter };
}
const select = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Banear a Alex' }));
/** A session socket the test can use to announce a change or ask for a re-read. */
let live = fakeLiveGateway();
function LiveWrapper({ children }: { children: ReactNode }) {
  return (
    <LiveGatewayProvider gateway={live.gateway}>{children}</LiveGatewayProvider>
  );
}

describe('Web moderation panel', () => {
  it('reloads a retained empty roster when inline moderation becomes visible', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.list).mockResolvedValueOnce({ ...page, members: [] });
    const props = {
      serverId,
      adapter,
      enabled: true,
      refreshNavigation: refresh,
      inline: true,
    };
    const view = render(<ModerationPanel {...props} active={false} />);
    await screen.findByText('No hay miembros en la página cargada.');
    view.rerender(<ModerationPanel {...props} active />);
    await screen.findByRole('button', { name: /^Alex/ });
    expect(adapter.list).toHaveBeenCalledTimes(2);
    expect(adapter.kick).not.toHaveBeenCalled();
  });

  it('refreshes an empty roster so a later join can be found and selected for expulsion', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.list).mockResolvedValueOnce({ ...page, members: [] });
    render(
      <ModerationPanel
        serverId={serverId}
        adapter={adapter}
        enabled
        refreshNavigation={refresh}
        inline
      />,
      { wrapper: LiveWrapper },
    );
    await screen.findByText('No hay miembros en la página cargada.');
    fireEvent.change(screen.getByLabelText('Buscar miembro para moderar'), {
      target: { value: 'Alex' },
    });
    // The join arrives as a live event; no button is needed to see the new member.
    act(() => live.resync());
    fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Expulsar a Alex' }));
    expect(
      screen.getByRole('button', { name: 'Expulsar miembro' }),
    ).toBeTruthy();
    expect(adapter.kick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Expulsar miembro' }));
    await screen.findByText(/miembro fue expulsado/);
    expect(adapter.kick).toHaveBeenCalledWith(
      serverId,
      page.members[0].membershipId,
      expect.any(AbortSignal),
    );
  });

  it('applies a temporary mute from the shared moderation workspace', async () => {
    const { adapter } = await open();
    fireEvent.click(
      screen.getByRole('button', { name: 'Aplicar mute a Alex' }),
    );
    expect(
      screen.getByRole('region', { name: 'Aplicar mute temporal' }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Duración del mute en minutos'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));
    await screen.findByText('Mute aplicado correctamente.');
    expect(vi.mocked(adapter.applyMute).mock.calls[0][1]).toMatchObject({
      membershipId: page.members[0].membershipId,
      reason: null,
    });
  });
  it('hides the entry without a current capability and does not fetch members', () => {
    const adapter = adapterFixture();
    render(
      <ModerationPanel
        serverId={serverId}
        adapter={adapter}
        enabled={false}
        refreshNavigation={refresh}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Moderación' })).toBeNull();
    expect(adapter.list).not.toHaveBeenCalled();
  });
  it('requires confirmation and preserves cancel without an API mutation', async () => {
    const { adapter } = await open();
    select();
    expect(
      screen.getByRole('region', { name: 'Confirmar baneo' }),
    ).toBeTruthy();
    expect(screen.getByText(/no podrá volver con invitaciones/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(adapter.ban).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByRole('region', {
          name: /Confirmar baneo|Confirmar revocación|Aplicar mute temporal/,
        }),
      ).toBeNull(),
    );
  });
  it('submits the optional reason and removes an acknowledged ban from the roster', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.list)
      .mockResolvedValueOnce(page)
      .mockResolvedValue({ ...page, members: [] });
    await open(adapter);
    select();
    fireEvent.change(screen.getByLabelText('Motivo (opcional)'), {
      target: { value: '  Repeated harassment  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Banear miembro' }));
    await screen.findByText(/El miembro está baneado/);
    expect(vi.mocked(adapter.ban).mock.calls[0][1].reason).toBe(
      'Repeated harassment',
    );
    expect(screen.queryByRole('button', { name: 'Banear a Alex' })).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });
  it('keeps safe permission/hierarchy feedback within confirmation', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('forbidden'));
    await open(adapter);
    select();
    fireEvent.click(screen.getByRole('button', { name: 'Banear miembro' }));
    await screen.findByText(/jerarquía del miembro/);
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeTruthy();
  });
  it('preserves the frozen intent across close and reopen without sending a new write', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('uncertain'));
    await open(adapter);
    select();
    fireEvent.click(screen.getByRole('button', { name: 'Banear miembro' }));
    await screen.findByRole('button', { name: 'Consultar estado' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Cerrar y resolver después' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
    expect(
      screen.getByRole('button', { name: 'Reintentar la misma acción' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Motivo (opcional)')).toHaveProperty(
      'disabled',
      true,
    );
    expect(adapter.ban).toHaveBeenCalledTimes(1);
  });
  it('disables unnamed rows while still allowing named ones', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    render(
      <ModerationPanel
        serverId={serverId}
        adapter={adapter}
        enabled
        refreshNavigation={refresh}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /^Nombre no disponible/ }),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Banear a / })).toHaveProperty(
        'disabled',
        true,
      ),
    );
    expect(
      screen.getByRole('button', { name: 'Reintentar nombres' }),
    ).toBeTruthy();
  });
});

describe('Web active bans', () => {
  async function catalog(adapter = adapterFixture()) {
    await open(adapter);
    expect(adapter.listBans).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Baneos activos' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }));
    await screen.findByRole('button', { name: 'Revocar baneo de Alex' });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Revocar baneo de Alex' }),
      ).toHaveProperty('disabled', false),
    );
    return adapter;
  }
  it('requires confirmation and supports Escape cancellation with focus return', async () => {
    const adapter = await catalog();
    const action = screen.getByRole('button', {
      name: 'Revocar baneo de Alex',
    });
    action.focus();
    fireEvent.click(action);
    const dialog = screen.getByRole('region', { name: 'Confirmar revocación' });
    const readsBeforeFocus = vi.mocked(adapter.listBans).mock.calls.length;
    fireEvent(window, new Event('focus'));
    expect(adapter.listBans).toHaveBeenCalledTimes(readsBeforeFocus);
    expect(
      screen.getByText(/No se reincorporará automáticamente/),
    ).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(adapter.revokeBan).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(action);
  });
  it('revokes by retained ban ID and keeps success when refresh fails', async () => {
    const adapter = await catalog();
    vi.mocked(adapter.listBans).mockRejectedValue(
      new ModerationError('service_unavailable'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Revocar baneo de Alex' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revocar baneo' }));
    await screen.findByText(/Baneo revocado/);
    expect(
      screen.queryByRole('button', { name: 'Revocar baneo de Alex' }),
    ).toBeNull();
    expect(adapter.revokeBan).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/lista está desactualizada/)).toBeTruthy();
  });
  it('preserves an uncertain revocation on close/reopen without another write', async () => {
    const adapter = await catalog();
    vi.mocked(adapter.revokeBan).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Revocar baneo de Alex' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revocar baneo' }));
    await screen.findByRole('button', { name: 'Reintentar la misma acción' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Cerrar y resolver después' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
    await screen.findByRole('button', { name: 'Reintentar la misma acción' });
    expect(adapter.revokeBan).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar la misma acción' }),
    );
    await screen.findByText(/Baneo revocado/);
    expect(vi.mocked(adapter.revokeBan).mock.calls[1][1]).toBe(
      vi.mocked(adapter.revokeBan).mock.calls[0][1],
    );
  });
  it('shows UUID and allows revocation without a name', async () => {
    const adapter = adapterFixture();
    await open(adapter);
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    fireEvent.click(screen.getByRole('button', { name: 'Baneos activos' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /^Nombre no encontrado/ }),
    );
    await screen.findByRole('button', { name: /^Revocar baneo de [0-9]/ });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^Revocar baneo de [0-9]/ }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Revocar baneo de [0-9]/ }),
    );
    expect(
      screen.getByRole('region', { name: 'Confirmar revocación' }).textContent,
    ).toContain('Nombre no encontrado');
    expect(
      screen.getByRole('region', { name: 'Confirmar revocación' }).textContent,
    ).toContain('22222222-2222-4222-8222-222222222222');
  });
  it('clears protected content when revocation loses authority', async () => {
    const adapter = await catalog();
    vi.mocked(adapter.revokeBan).mockRejectedValue(
      new ModerationError('forbidden'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Revocar baneo de Alex' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revocar baneo' }));
    await screen.findByText(/moderación ya no está disponible/);
    expect(
      screen.queryByRole('button', { name: /^Revocar baneo de/ }),
    ).toBeNull();
    await waitFor(() =>
      expect(
        screen.queryByRole('region', {
          name: /Confirmar baneo|Confirmar revocación|Aplicar mute temporal/,
        }),
      ).toBeNull(),
    );
  });
  it('shows an empty catalog and reads nothing again on window focus', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listBans).mockResolvedValue({
      serverId,
      bans: [],
      nextCursor: null,
    });
    await open(adapter);
    fireEvent.click(screen.getByRole('button', { name: 'Baneos activos' }));
    await screen.findByText(/No hay baneos activos/);
    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => {});
    expect(adapter.listBans).toHaveBeenCalledTimes(1);
    expect(adapter.revokeBan).not.toHaveBeenCalled();
  });
});

describe('Web moderation reports', () => {
  async function inbox(adapter = adapterFixture()) {
    render(
      <ModerationPanel
        serverId={serverId}
        adapter={adapter}
        enabled
        refreshNavigation={refresh}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
    expect(adapter.listReports).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reportes' }));
    await screen.findByRole('heading', { name: 'Usuario reportado' });
    return adapter;
  }

  it('renders stable IDs and confirms review without another moderation action', async () => {
    const adapter = await inbox();
    expect(screen.getByText(/Repeated harassment/)).toBeInTheDocument();
    expect(screen.getByText(session.identity.userId)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Marcar como revisado' }),
    );
    expect(
      screen.getByRole('region', { name: /Marcar este reporte como revisado/ }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar revisado' }));
    await screen.findByText('Reporte marcado como revisado.');
    expect(adapter.resolveReport).toHaveBeenCalledTimes(1);
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(adapter.applyMute).not.toHaveBeenCalled();
  });

  it('keeps an uncertain dismissal explicit and supports duplicate profile names', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(
      new Map([
        [session.identity.userId, 'Alex'],
        [page.members[0].userId, 'Alex'],
      ]),
    );
    vi.mocked(adapter.resolveReport!).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    await inbox(adapter);
    expect(screen.getAllByText('Alex')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Descartar reporte' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar descartado' }),
    );
    await screen.findByRole('button', {
      name: 'Reintentar la misma resolución',
    });
    expect(adapter.resolveReport).toHaveBeenCalledTimes(1);
  });
});

describe('Web member expulsion', () => {
  it('confirms the named incarnation, permits cancellation and restores focus', async () => {
    const { adapter } = await open();
    const opener = screen.getByRole('button', { name: 'Expulsar a Alex' });
    fireEvent.click(opener);
    expect(
      screen.getByRole('region', { name: 'Confirmar expulsión' }),
    ).toBeTruthy();
    expect(screen.getByText(/otra invitación válida/)).toBeTruthy();
    expect(adapter.kick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar expulsión' }));
    expect(adapter.kick).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: 'Expulsar miembro' }));
    await screen.findByText(/miembro fue expulsado/);
    expect(adapter.kick).toHaveBeenCalledWith(
      serverId,
      page.members[0].membershipId,
      expect.any(AbortSignal),
    );
  });
  it('keeps uncertain intent through close/reopen and retries only after another click', async () => {
    const { adapter } = await open();
    vi.mocked(adapter.kick!).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expulsar a Alex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expulsar miembro' }));
    await screen.findByRole('button', { name: 'Reintentar esta expulsión' });
    expect(adapter.kick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Volver al servidor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Moderación' }));
    expect(
      screen.getByRole('region', { name: 'Confirmar expulsión' }),
    ).toBeTruthy();
    expect(adapter.kick).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar esta expulsión' }),
    );
    await screen.findByText(/miembro fue expulsado/);
    expect(vi.mocked(adapter.kick!).mock.calls.map((call) => call[1])).toEqual([
      page.members[0].membershipId,
      page.members[0].membershipId,
    ]);
  });
});
