import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, type LoginHandler } from '@discordia/shared';
import { AuthScreen } from './AuthScreen';

afterEach(clearActiveSession);

function fillPassword() {
  fireEvent.change(screen.getByLabelText('Correo electrónico'), {
    target: { value: 'person@example.test' },
  });
  fireEvent.change(screen.getByLabelText('Contraseña'), {
    target: { value: 'correct-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
}

describe('Web two-factor login', () => {
  it('keeps navigation pending until TOTP verification succeeds', async () => {
    const complete = vi.fn().mockResolvedValue({
      email: 'person@example.test',
      displayName: 'Person',
    });
    const login: LoginHandler = vi.fn().mockResolvedValue({
      kind: 'two_factor_required',
      expiresAt: '2026-10-22T21:05:00Z',
      complete,
    });
    const navigate = vi.fn();
    render(<AuthScreen login={login} navigate={navigate} />);

    fillPassword();
    expect(
      await screen.findByText('Elegí el segundo factor'),
    ).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Código de seis dígitos'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y entrar' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/home', true));
    expect(complete).toHaveBeenCalledWith({ method: 'totp', code: '123456' });
  });

  it('offers recovery input, advice, and explicit challenge cancellation', async () => {
    const complete = vi.fn().mockResolvedValue({
      email: 'person@example.test',
      displayName: 'Person',
    });
    const login: LoginHandler = vi.fn().mockResolvedValue({
      kind: 'two_factor_required',
      expiresAt: '2026-10-22T21:05:00Z',
      complete,
    });
    const navigate = vi.fn();
    const view = render(<AuthScreen login={login} navigate={navigate} />);
    fillPassword();
    await screen.findByText('Elegí el segundo factor');

    fireEvent.click(screen.getByLabelText('Código de recuperación'));
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Código de recuperación' }),
      {
        target: { value: 'ABCD-EFGH' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y entrar' }));
    expect(
      await screen.findByText('Código de recuperación usado'),
    ).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(navigate).toHaveBeenCalledWith('/home', true);

    view.unmount();
    render(<AuthScreen login={login} navigate={navigate} />);
    fillPassword();
    await screen.findByText('Elegí el segundo factor');
    fireEvent.click(
      screen.getByRole('button', { name: 'Volver al ingreso con contraseña' }),
    );
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
  });
});
