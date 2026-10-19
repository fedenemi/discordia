import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  ServerError,
} from '@discordia/shared';
import {
  deferred,
  session,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { LeaveServer } from './LeaveServer';

const server = {
  id: 'server',
  name: 'La Taberna',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};
const member = {
  serverId: server.id,
  membershipId: 'confirmed-incarnation',
  isOwner: false,
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function show(owner = false) {
  const adapter = {
    current: vi.fn().mockResolvedValue({ ...member, isOwner: owner }),
    leave: vi.fn().mockResolvedValue(undefined),
  };
  const departed = vi.fn();
  render(<LeaveServer server={server} adapter={adapter} departed={departed} />);
  fireEvent.click(screen.getByRole('button', { name: 'Salir del servidor' }));
  return { adapter, departed };
}
it('contains focus, allows cancellation, and never writes without confirmation', async () => {
  const { adapter } = show();
  await screen.findByRole('button', { name: 'Confirmar salida' });
  expect(
    screen.getByRole('heading', { name: '¿Salir de La Taberna?' }),
  ).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() =>
    expect(document.querySelector('dialog')).toHaveAttribute(
      'data-state',
      'closed',
    ),
  );
  expect(adapter.leave).not.toHaveBeenCalled();
});
it('blocks owner departure and explains the existing transfer/delete restriction', async () => {
  const { adapter } = show(true);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'transferencia de propiedad',
  );
  expect(
    screen.queryByRole('button', { name: 'Confirmar salida' }),
  ).not.toBeInTheDocument();
  expect(adapter.leave).not.toHaveBeenCalled();
});
it('locks pending dismissal, then recovers a lost response with a read only', async () => {
  const { adapter, departed } = show();
  const write = deferred<void>();
  adapter.leave.mockReturnValueOnce(write.promise);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirmar salida' }),
  );
  expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  fireEvent(
    document.querySelector('dialog')!,
    new Event('cancel', { cancelable: true }),
  );
  expect(document.querySelector('dialog')).toHaveAttribute(
    'data-state',
    'open',
  );
  write.reject(new ServerError('No pudimos confirmar la salida.', true));
  adapter.current.mockResolvedValueOnce(null);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Comprobar membresía' }),
  );
  await waitFor(() => expect(departed).toHaveBeenCalledTimes(1));
  expect(adapter.leave).toHaveBeenCalledExactlyOnceWith(
    server.id,
    member.membershipId,
    expect.any(AbortSignal),
  );
});
