import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  clearActiveSession,
  getSessionState,
} from '@discordia/shared';
import { RegisterScreen } from './RegisterScreen';
import { RegistrationEnergyProvider } from './RegistrationEnergy';

afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const user = { email: 'new@example.test', displayName: 'New Person' };
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function completeForm() {
  fill('Nombre de usuario', 'New Person');
  fill('Correo electrónico', user.email);
  fill('Contraseña', 'Password1');
  fill('Confirmar contraseña', 'Password1');
}
const button = () => screen.getByRole('button', { name: 'Crear cuenta' });

describe('registration energy interaction', () => {
  it('fills progressively but admits only valid input, including matching passwords', () => {
    const register = vi.fn();
    render(<RegisterScreen register={register} navigate={vi.fn()} />);
    expect(button()).toBeDisabled();
    expect(document.querySelector('.registration-charge')).toHaveStyle(
      '--charge: 0',
    );
    fill('Correo electrónico', 'n');
    const partial = Number(
      (
        document.querySelector('.registration-charge') as HTMLElement
      ).style.getPropertyValue('--charge'),
    );
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(1);
    completeForm();
    expect(button()).toBeEnabled();
    fill('Confirmar contraseña', 'different');
    expect(button()).toBeDisabled();
    fireEvent.submit(button().closest('form')!);
    expect(register).not.toHaveBeenCalled();
    expect(
      screen.getByText('Las contraseñas no coinciden.'),
    ).toBeInTheDocument();
  });

  it('retains the failure glow, safe error and data, and requires an actual edit before retry', async () => {
    const register = vi
      .fn()
      .mockRejectedValue(
        new AuthError('email_in_use', 'Este correo ya está registrado.'),
      );
    const navigate = vi.fn();
    render(<RegisterScreen register={register} navigate={navigate} />);
    completeForm();
    await act(async () => fireEvent.click(button()));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Este correo ya está registrado.',
    );
    expect(button()).toBeDisabled();
    expect(document.querySelector('.registration-charge')).toHaveAttribute(
      'data-ready',
      'true',
    );
    expect(screen.getByLabelText('Contraseña')).toHaveValue('Password1');
    fireEvent.submit(button().closest('form')!);
    expect(register).toHaveBeenCalledTimes(1);
    fill('Nombre de usuario', 'New Person');
    expect(button()).toBeDisabled();
    fill('Nombre de usuario', 'Edited Person');
    expect(button()).toBeEnabled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('creates a session once, reveals the destination only after the wave covers it, then removes the overlay', async () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    const register = vi.fn().mockResolvedValue(user);
    render(
      <RegistrationEnergyProvider>
        <RegisterScreen register={register} navigate={navigate} />
      </RegistrationEnergyProvider>,
    );
    completeForm();
    await act(async () => {
      fireEvent.click(button());
      fireEvent.submit(button().closest('form')!);
    });
    expect(register).toHaveBeenCalledOnce();
    expect(getSessionState().user).toEqual(user);
    expect(
      screen.getByRole('status', {
        name: 'Cuenta creada. Entrando a tu comunidad…',
      }),
    ).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1599));
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/home', true);
    await act(async () => vi.advanceTimersByTime(1200));
    expect(document.querySelector('.registration-burst')).toBeNull();
  });

  it('skips the burst and navigation delay for reduced motion', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const navigate = vi.fn();
    render(
      <RegistrationEnergyProvider>
        <RegisterScreen
          register={vi.fn().mockResolvedValue(user)}
          navigate={navigate}
        />
      </RegistrationEnergyProvider>,
    );
    completeForm();
    await act(async () => fireEvent.click(button()));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/home', true);
    expect(document.querySelector('.registration-burst')).toBeNull();
  });
});
