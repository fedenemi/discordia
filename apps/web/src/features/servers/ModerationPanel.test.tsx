import {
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
  await screen.findByText('Alex');
  return { ...view, adapter };
}
const select = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Banear a Alex' }));
describe('Web moderation panel', () => {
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
      screen.getByRole('dialog', { name: 'Confirmar baneo' }),
    ).toBeTruthy();
    expect(screen.getByText(/no podrá volver con invitaciones/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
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
