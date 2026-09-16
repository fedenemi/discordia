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

function renderApp() {
  return render(
    <App
      login={mockAuthAdapter.login}
      logout={() => Promise.resolve()}
      refreshSession={() => Promise.resolve()}
    />,
  );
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

  it('registers a simulated user and displays that identity in Home', async () => {
    renderApp();
    click('Registrarse');
    click('Crear cuenta');
    expect(
      screen.getByText('Ingresá un nombre de usuario.'),
    ).toBeInTheDocument();
    fill('Nombre de usuario', 'Nueva persona');
    fill('Correo electrónico', 'new@example.test');
    fill('Contraseña', 'Password1');
    fill('Confirmar contraseña', 'different');
    click('Crear cuenta');
    expect(
      screen.getByText('Las contraseñas no coinciden.'),
    ).toBeInTheDocument();
    fill('Confirmar contraseña', 'Password1');
    click('Crear cuenta');
    expect(
      await screen.findByRole('heading', { name: '¡Hola, Nueva persona!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('new@example.test')).toBeInTheDocument();
  });

  it('shows duplicate registration feedback and returns to login', async () => {
    window.history.replaceState(null, '', '/register');
    renderApp();
    fill('Nombre de usuario', 'Alex');
    fill('Correo electrónico', 'alex.gamer@gmail.com');
    fill('Contraseña', 'Password1');
    fill('Confirmar contraseña', 'Password1');
    click('Crear cuenta');
    expect(
      await screen.findByText('Ese correo electrónico ya está en uso.'),
    ).toBeInTheDocument();
    click('Iniciá sesión');
    expect(
      screen.getByRole('heading', { name: 'Discordia' }),
    ).toBeInTheDocument();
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
