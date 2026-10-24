import { StrictMode, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  mockServersAdapter,
  ServerError,
  useActionToasts,
  useActionToastResult,
  type ServerChannel,
} from '@discordia/shared';
import { ActionToast, ToastProvider } from './ActionToast';
import { CreateChannelForm } from '../../features/servers/CreateChannelForm';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('expires success after 3.5 seconds and keeps errors until explicitly dismissed', () => {
  vi.useFakeTimers();
  render(
    <ToastProvider>
      <ActionToast message="Guardado" tone="success" />
      <ActionToast message="No se pudo guardar" />
    </ToastProvider>,
  );
  act(() => vi.advanceTimersByTime(3500));
  expect(screen.queryByText('Guardado')).toBeNull();
  act(() => vi.advanceTimersByTime(60000));
  expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar notificación' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('retains errors across form departure, avoids StrictMode duplicates and does not replay a dismissed error', () => {
  const view = render(
    <StrictMode>
      <ToastProvider>
        <ActionToast message="Falló la operación" />
      </ToastProvider>
    </StrictMode>,
  );
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar notificación' }));
  view.rerender(
    <StrictMode>
      <ToastProvider>
        <ActionToast message="Falló la operación" />
      </ToastProvider>
    </StrictMode>,
  );
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(
    <StrictMode>
      <ToastProvider>
        <ActionToast message="Otro error" />
      </ToastProvider>
    </StrictMode>,
  );
  view.rerender(
    <StrictMode>
      <ToastProvider />
    </StrictMode>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Otro error');
});

it('queues new feedback behind one visible error and gives a waiting success its full reading time', () => {
  vi.useFakeTimers();
  const view = render(
    <ToastProvider>
      <ActionToast message="Primero" />
    </ToastProvider>,
  );
  view.rerender(
    <ToastProvider>
      <ActionToast message="Segundo" />
    </ToastProvider>,
  );
  view.rerender(
    <ToastProvider>
      <ActionToast message="Aplicado" tone="success" />
    </ToastProvider>,
  );
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('Primero');
  expect(screen.queryByText('Segundo')).toBeNull();
  expect(screen.queryByText('Aplicado')).toBeNull();
  act(() => vi.advanceTimersByTime(60000));
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar notificación' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Segundo');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar notificación' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Aplicado');
  act(() => vi.advanceTimersByTime(3499));
  expect(screen.getByRole('status')).toHaveTextContent('Aplicado');
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole('status')).toBeNull();
});

it('allows more reading time for a longer confirmation without resetting on queued feedback', () => {
  vi.useFakeTimers();
  const message = `Canal ${'n'.repeat(100)} creado.`;
  const view = render(
    <ToastProvider>
      <ActionToast message={message} tone="success" />
      <ActionToast tone="success" />
    </ToastProvider>,
  );
  act(() => vi.advanceTimersByTime(3500));
  expect(screen.getByRole('status')).toHaveTextContent(message);
  view.rerender(
    <ToastProvider>
      <ActionToast message={message} tone="success" />
      <ActionToast message="Siguiente" tone="success" />
    </ToastProvider>,
  );
  expect(screen.queryByText('Siguiente')).toBeNull();
  act(() => vi.advanceTimersByTime(1000 + message.length * 50 - 3500));
  expect(screen.queryByText(message)).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Siguiente');
});

it.each([false, true])(
  'copies the displayed safe error and handles clipboard rejection=%s',
  async (failed) => {
    const writeText = failed
      ? vi.fn().mockRejectedValue(new Error('denied'))
      : vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(
      <ToastProvider>
        <ActionToast message="Mensaje seguro" />
      </ToastProvider>,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Copiar error' })),
    );
    expect(writeText).toHaveBeenCalledWith('Mensaje seguro');
    expect(screen.getByRole('alert')).toHaveTextContent('Mensaje seguro');
    expect(screen.getByRole('status')).toHaveTextContent(
      failed ? 'No se pudo copiar' : 'Error copiado',
    );
    if (failed) expect(screen.queryByText('Error copiado')).toBeNull();
  },
);

it('keeps error controls reachable inside the current native dialog and after it closes', async () => {
  render(
    <ToastProvider>
      <dialog aria-label="Edición">
        <button>Campo</button>
      </dialog>
      <ActionToast message="Error del servidor" />
    </ToastProvider>,
  );
  const dialog = screen.getByLabelText('Edición') as HTMLDialogElement;
  await act(async () => dialog.showModal());
  const close = screen.getByRole('button', { name: 'Cerrar notificación' });
  expect(dialog.contains(close)).toBe(true);
  await act(async () => dialog.close());
  expect(
    dialog.contains(
      screen.getByRole('button', { name: 'Cerrar notificación' }),
    ),
  ).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent('Error del servidor');
});

it('announces only a new acknowledgement, excluding initial snapshots and rerenders', () => {
  function Result({ value }: { value: object | null }) {
    useActionToastResult(value, 'Cambio confirmado');
    return null;
  }
  const initial = {};
  const next = {};
  const view = render(
    <ToastProvider>
      <Result value={initial} />
    </ToastProvider>,
  );
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(
    <ToastProvider>
      <Result value={next} />
    </ToastProvider>,
  );
  view.rerender(
    <ToastProvider>
      <Result value={next} />
    </ToastProvider>,
  );
  expect(screen.getAllByRole('status')).toHaveLength(1);
});

it('confirms channel creation only after the server accepts and survives form closure', async () => {
  let accept!: (channel: ServerChannel) => void;
  const createChannel = vi.fn(
    () =>
      new Promise<ServerChannel>((resolve) => {
        accept = resolve;
      }),
  );
  function Workspace() {
    const [open, setOpen] = useState(true);
    return open ? (
      <CreateChannelForm
        serverId="server"
        adapter={{ ...mockServersAdapter, createChannel }}
        created={() => setOpen(false)}
      />
    ) : (
      <p>Canales</p>
    );
  }
  render(
    <ToastProvider>
      <Workspace />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByLabelText('Nombre'), {
    target: { value: 'noticias' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Crear canal' }));
  expect(screen.queryByText('Canal noticias creado.')).toBeNull();
  await act(async () =>
    accept({
      id: 'channel',
      name: 'noticias',
      kind: 'text',
      position: 0,
      version: 1,
    }),
  );
  expect(screen.getByText('Canales')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(
    'Canal noticias creado.',
  );
});

it('retains a rejected channel draft and presents one persistent safe error without success', async () => {
  const failure = new ServerError('unavailable');
  render(
    <ToastProvider>
      <CreateChannelForm
        serverId="server"
        adapter={{
          ...mockServersAdapter,
          createChannel: vi.fn().mockRejectedValue(failure),
        }}
        created={vi.fn()}
      />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByLabelText('Nombre'), {
    target: { value: 'noticias' },
  });
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Crear canal' })),
  );
  expect(screen.getByLabelText('Nombre')).toHaveValue('noticias');
  expect(screen.getByRole('alert')).toHaveTextContent(failure.message);
  expect(screen.getByRole('alert').closest('form')).not.toBeNull();
  expect(screen.queryByLabelText('Notificaciones de acciones')).toBeNull();
  expect(screen.queryByText('Canal noticias creado.')).toBeNull();
});

it('ignores empty imperative notices', () => {
  function Empty() {
    const publish = useActionToasts()?.publish;
    return <button onClick={() => publish?.(' ')}>Vacío</button>;
  }
  render(
    <ToastProvider>
      <Empty />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText('Vacío'));
  expect(screen.queryByRole('status')).toBeNull();
});
