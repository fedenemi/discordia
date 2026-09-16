import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { clearActiveSession, mockAuthAdapter } from '@discordia/shared';
import { vi } from 'vitest';

import { App } from './App';

beforeEach(() => {
  clearActiveSession();
  window.history.replaceState(null, '', '/login');
});
afterEach(cleanup);

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), {
    target: { value },
  });
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('Web authentication journey', () => {
  it('identifies the client and signs in and out with the shared session', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    render(
      <App
        login={mockAuthAdapter.login}
        logout={logout}
        refreshSession={() => Promise.resolve()}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Discordia' }),
    ).toBeInTheDocument();
    click('Iniciar sesión');
    expect(screen.getByRole('button', { name: 'Ingresando…' })).toBeDisabled();
    expect(
      await screen.findByRole('heading', { name: '¡Hola, AlexGamer!' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/home');
    click('Cerrar sesión');
    await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    expect(
      screen.getByRole('heading', { name: 'Discordia' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    fireEvent.popState(window, {});
  });

  it('retains values and shows field and service errors', async () => {
    render(
      <App
        login={mockAuthAdapter.login}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
      />,
    );
    fill('Correo electrónico', 'invalid');
    fill('Contraseña', '');
    click('Iniciar sesión');
    expect(
      screen.getByText('Ingresá un correo electrónico válido.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ingresá tu contraseña.')).toBeInTheDocument();
    fill('Correo electrónico', 'user@example.test');
    fill('Contraseña', 'wrong');
    click('Iniciar sesión');
    expect(
      await screen.findByText('El correo o la contraseña son incorrectos.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico')).toHaveValue(
      'user@example.test',
    );
  });

  it.each(['/home', '/unknown'])(
    'protects or normalizes direct route %s',
    (path) => {
      window.history.replaceState(null, '', path);
      render(
        <App
          login={mockAuthAdapter.login}
          logout={() => Promise.resolve()}
          refreshSession={() => Promise.resolve()}
        />,
      );
      expect(
        screen.getByRole('heading', { name: 'Discordia' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Cerrar sesión' }),
      ).not.toBeInTheDocument();
    },
  );
});
