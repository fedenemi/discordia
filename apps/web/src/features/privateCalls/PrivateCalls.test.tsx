import { StrictMode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  PrivateCallsProvider,
  type PrivateCallOptions,
  type PrivateCallSession,
} from '@discordia/shared';
import {
  FakeCallSocket,
  call,
  deviceFixture,
  endpoint,
  id,
  login,
  other,
} from '../../../../../packages/shared/src/privateCalls/fixtures.test-support';
import {
  bindWebCallLifecycle,
  PrivateCallButton,
  WebCallPanel,
} from './PrivateCalls';
const owners: PrivateCallSession[] = [];
afterEach(() => {
  cleanup();
  owners.splice(0).forEach((owner) => owner.dispose());
  clearActiveSession();
  vi.restoreAllMocks();
});
function fixture() {
  login(other);
  const sockets: FakeCallSocket[] = [],
    device = deviceFixture();
  let next = 100;
  const names = vi.fn(
    async () => new Map([[id(1), { displayName: 'Ana', avatarUrl: null }]]),
  );
  const options: PrivateCallOptions = {
    base: 'https://gateway.example',
    open: () => {
      const socket = new FakeCallSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    audio: device.factory,
    refresh: vi.fn(async () => {}),
    createId: () => id(next++),
  };
  const bind = (owner: PrivateCallSession) => {
    owners.push(owner);
    owner.resume();
    return () => {};
  };
  return { sockets, device, names, options, bind };
}
it('keeps incoming controls outside the DM, accepts, renders audio state and hangs up locally', async () => {
  const f = fixture();
  render(
    <PrivateCallsProvider options={f.options} bindLifecycle={f.bind}>
      <main>Perfil</main>
      <WebCallPanel names={f.names} />
    </PrivateCallsProvider>,
  );
  act(() => {
    f.sockets[0].ready();
    f.sockets[0].emit({
      type: 'call.state.v1',
      call: call({ caller_endpoint: id(12) }),
    });
  });
  expect(screen.getByText('Perfil')).toBeTruthy();
  expect(screen.getByText('Llamada entrante')).toBeTruthy();
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Ana' })).toBeTruthy(),
  );
  expect(f.device.factory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Aceptar llamada' }));
  const request = f.sockets[0].commands('call.accept.v1')[0];
  act(() =>
    f.sockets[0].emit({
      type: 'call.ack.v1',
      request_id: request.request_id,
      call: call({
        caller_endpoint: id(12),
        state: 'active',
        revision: 1,
        callee_endpoint: endpoint,
      }),
    }),
  );
  await waitFor(() => expect(f.device.factory).toHaveBeenCalledOnce());
  expect(screen.getByText('Conectando audio…')).toBeTruthy();
  act(() => f.device.events().connected());
  expect(screen.getByText('Llamada conectada')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Silenciar micrófono' }));
  expect(
    screen
      .getByRole('button', { name: 'Activar micrófono' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Colgar llamada' }));
  expect(f.device.device.close).toHaveBeenCalledOnce();
});
it('provides rejection without capture and reports backend no-answer', () => {
  const f = fixture();
  render(
    <PrivateCallsProvider options={f.options} bindLifecycle={f.bind}>
      <WebCallPanel names={f.names} />
    </PrivateCallsProvider>,
  );
  act(() => {
    f.sockets[0].ready();
    f.sockets[0].emit({ type: 'call.state.v1', call: call() });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar llamada' }));
  expect(f.sockets[0].commands('call.reject.v1')).toHaveLength(1);
  expect(f.device.factory).not.toHaveBeenCalled();
  act(() =>
    f.sockets[0].emit({
      type: 'call.state.v1',
      call: call({
        state: 'ended',
        revision: 1,
        reason: 'no_answer',
        ended_at: '2026-11-08T12:00:31Z',
      }),
    }),
  );
  expect(screen.getByText('No hubo respuesta')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar llamada' }));
  expect(screen.queryByLabelText('Llamada privada')).toBeNull();
});
it('requires an existing DM and lets an uncertain start be cancelled', () => {
  const f = fixture();
  const tree = (conversationId?: string) => (
    <PrivateCallsProvider options={f.options} bindLifecycle={f.bind}>
      <PrivateCallButton conversationId={conversationId} name="Ana" />
      <WebCallPanel names={f.names} />
    </PrivateCallsProvider>
  );
  const view = render(tree());
  act(() => f.sockets[0].ready());
  expect(
    (screen.getByRole('button', { name: 'Llamar a Ana' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  view.rerender(tree(id(21)));
  fireEvent.click(screen.getByRole('button', { name: 'Llamar a Ana' }));
  expect(f.sockets[0].commands('call.start.v1')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar llamada' }));
  expect(f.sockets[0].close).toHaveBeenCalled();
});
it('retires StrictMode sockets, ignores hidden-tab events and binds actual page departure', () => {
  const f = fixture();
  render(
    <StrictMode>
      <PrivateCallsProvider options={f.options} bindLifecycle={f.bind}>
        Workspace
      </PrivateCallsProvider>
    </StrictMode>,
  );
  expect(f.sockets).toHaveLength(2);
  expect(f.sockets[0].close).toHaveBeenCalled();
  const owner = { suspend: vi.fn(), resume: vi.fn() };
  const unbind = bindWebCallLifecycle(owner as unknown as PrivateCallSession);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(owner.suspend).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('pagehide'));
  expect(owner.suspend).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event('pageshow'));
  expect(owner.resume).toHaveBeenCalledTimes(2);
  unbind();
  window.dispatchEvent(new Event('pagehide'));
  expect(owner.suspend).toHaveBeenCalledOnce();
});

it('expands and minimizes the active call without reacquiring or closing media', async () => {
  const f = fixture();
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(
    function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  );
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.removeAttribute('open');
  });
  render(
    <PrivateCallsProvider options={f.options} bindLifecycle={f.bind}>
      <WebCallPanel names={f.names} />
    </PrivateCallsProvider>,
  );
  act(() => {
    f.sockets[0].ready();
    f.sockets[0].emit({
      type: 'call.state.v1',
      call: call({ caller_endpoint: id(12) }),
    });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Aceptar llamada' }));
  const request = f.sockets[0].commands('call.accept.v1')[0];
  act(() =>
    f.sockets[0].emit({
      type: 'call.ack.v1',
      request_id: request.request_id,
      call: call({
        caller_endpoint: id(12),
        state: 'active',
        revision: 1,
        callee_endpoint: endpoint,
      }),
    }),
  );
  await waitFor(() => expect(f.device.factory).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Ampliar llamada' }));
  expect(screen.getByRole('dialog', { name: 'Llamada ampliada' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Minimizar' }));
  expect(screen.queryByRole('dialog', { name: 'Llamada ampliada' })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Ampliar llamada' }),
    ),
  );
  expect(f.device.factory).toHaveBeenCalledOnce();
  expect(f.device.device.close).not.toHaveBeenCalled();
});
