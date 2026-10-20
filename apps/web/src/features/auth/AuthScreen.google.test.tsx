import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  GoogleLoginError,
  getSessionState,
} from '@discordia/shared';
import { AuthScreen } from './AuthScreen';

afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('confirms a first link without submitting the unrelated password-login form', async () => {
  const login = vi.fn();
  const google = vi
    .fn()
    .mockRejectedValueOnce(new GoogleLoginError('link_required'))
    .mockResolvedValueOnce({
      email: 'learner@gmail.com',
      displayName: 'Learner',
    });
  const navigate = vi.fn();
  render(<AuthScreen login={login} googleLogin={google} navigate={navigate} />);
  await act(async () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Continuar con Google' }),
    ),
  );
  expect(screen.getByRole('alert').textContent).toContain(
    'Confirmá tu contraseña',
  );
  fireEvent.change(screen.getByLabelText('Contraseña'), {
    target: { value: 'own-password' },
  });
  await act(async () =>
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Confirmar vínculo con mi contraseña',
      }),
    ),
  );
  expect(google.mock.calls[1][0].linkPassword).toBe('own-password');
  expect(login).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledWith('/home', true);
  expect(getSessionState().user?.displayName).toBe('Learner');
});

it('cancels retired screens and ignores a late provider result', async () => {
  let finish!: (value: { email: string; displayName: string }) => void;
  const google = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const navigate = vi.fn();
  const view = render(
    <AuthScreen login={vi.fn()} googleLogin={google} navigate={navigate} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Continuar con Google' }));
  view.unmount();
  expect(google.mock.calls[0][0].signal.aborted).toBe(true);
  await act(async () =>
    finish({ email: 'late@gmail.com', displayName: 'Late' }),
  );
  expect(navigate).not.toHaveBeenCalled();
  expect(getSessionState().user).toBeUndefined();
});
