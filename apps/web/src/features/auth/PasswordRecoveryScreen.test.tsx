import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthError, type PasswordRecoveryAdapter } from '@discordia/shared';
import { ToastProvider } from '../../components/ui/ActionToast';
import { RecoveryScreen } from './PasswordRecoveryScreen';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function recovery(
  requestPasswordRecovery: PasswordRecoveryAdapter['requestPasswordRecovery'],
) {
  const navigate = vi.fn();
  render(
    <ToastProvider>
      <RecoveryScreen
        adapter={{ requestPasswordRecovery, resetPassword: vi.fn() }}
        navigate={navigate}
      />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByLabelText('Correo electrónico'), {
    target: { value: 'user@example.com' },
  });
  return navigate;
}

it('replaces the accepted recovery form with persistent email instructions and a login link', async () => {
  vi.useFakeTimers();
  let accept!: () => void;
  const request = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        accept = resolve;
      }),
  );
  const navigate = recovery(request);
  fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
  expect(screen.getByLabelText('Correo electrónico')).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => accept());
  expect(request).toHaveBeenCalledWith('user@example.com');
  expect(screen.queryByLabelText('Correo electrónico')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Enviar enlace' })).toBeNull();
  act(() => vi.advanceTimersByTime(60000));
  expect(screen.getByRole('status')).toHaveTextContent(
    'Si existe una cuenta asociada, vas a recibir un enlace para recuperar el acceso.',
  );
  expect(screen.queryByLabelText('Notificaciones de acciones')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'Volver al inicio de sesión' }),
  );
  expect(navigate).toHaveBeenCalledWith('/login');
});

it('keeps a rejected recovery request and its safe error inside the form', async () => {
  const failure = new AuthError(
    'recovery_unavailable',
    'No se pudo enviar la solicitud.',
  );
  recovery(vi.fn().mockRejectedValue(failure));
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' })),
  );
  expect(screen.getByLabelText('Correo electrónico')).toHaveValue(
    'user@example.com',
  );
  expect(screen.getByRole('alert').closest('form')).not.toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(failure.message);
  expect(screen.queryByLabelText('Notificaciones de acciones')).toBeNull();
});
