import {
  AuthError,
  setActiveSession,
  type AuthenticatedSession,
  type LoginHandler,
} from '@discordia/shared';
import { act, render, screen, waitFor } from '@testing-library/react';
import { user } from '../test/user';
import { describe, expect, it, vi } from 'vitest';

import { createLocalWorkspaceServices } from '../platform/services';
import { App, type AppServices } from './App';

const session: AuthenticatedSession = {
  accessToken: 'a.b.c',
  tokenType: 'Bearer',
  accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  identity: { userId: 'user-1', sessionId: 'session-1', isStaff: false },
};

function services(overrides: Partial<AppServices> = {}): AppServices {
  return {
    login: vi.fn<LoginHandler>(),
    register: vi.fn(),
    recovery: {
      requestPasswordRecovery: vi.fn(async () => undefined),
      resetPassword: vi.fn(async () => undefined),
    },
    readPlatformStatus: vi.fn(async () => {
      throw new Error('platform_status_unavailable');
    }),
    restoreSession: vi.fn(async () => {
      throw new Error('no saved login');
    }),
    workspace: createLocalWorkspaceServices(),
    logOut: vi.fn(async () => undefined),
    startSessionRefresh: vi.fn(() => () => undefined),
    ...overrides,
  };
}

describe('App', () => {
  it('shows the splash while the saved session is being restored', () => {
    render(
      <App
        services={services({ restoreSession: () => new Promise(() => {}) })}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Conectando');
  });

  it('opens the workspace when restoration stores a session', async () => {
    render(
      <App
        services={services({
          restoreSession: async () => setActiveSession(session),
        })}
      />,
    );
    expect(
      await screen.findByRole('navigation', { name: 'Servidores' }),
    ).toBeInTheDocument();
  });

  it('signs in from the login screen and starts refresh scheduling', async () => {
    const login = vi.fn<LoginHandler>(async ({ email }) => {
      setActiveSession(session);
      return { email, displayName: 'Ana' };
    });
    const provided = services({ login });
    render(<App services={provided} />);

    await user.type(
      await screen.findByLabelText('Correo electrónico'),
      'ana@example.com',
    );
    await user.type(screen.getByLabelText('Contraseña'), 'Secret123');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    expect(await screen.findByText('¡Hola, Ana!')).toBeInTheDocument();
    expect(provided.startSessionRefresh).toHaveBeenCalled();
  });

  it('keeps field errors beside the inputs and shows a rejected login', async () => {
    const login = vi.fn<LoginHandler>(async () => {
      throw new AuthError('login_failed', 'Correo o contraseña incorrectos.');
    });
    render(<App services={services({ login })} />);
    const submit = await screen.findByRole('button', {
      name: 'Iniciar sesión',
    });

    await user.click(submit);
    expect(login).not.toHaveBeenCalled();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);

    await user.type(
      screen.getByLabelText('Correo electrónico'),
      'ana@example.com',
    );
    await user.type(screen.getByLabelText('Contraseña'), 'Secret123');
    await user.click(submit);
    expect(
      await screen.findByText('Correo o contraseña incorrectos.'),
    ).toBeInTheDocument();
  });

  it('asks for the second factor and can switch to a recovery code', async () => {
    const complete = vi.fn(async () => {
      setActiveSession(session);
      return { email: 'ana@example.com', displayName: 'Ana' };
    });
    const login = vi.fn<LoginHandler>(async () => ({
      kind: 'two_factor_required',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      complete,
    }));
    render(<App services={services({ login })} />);

    await user.type(
      await screen.findByLabelText('Correo electrónico'),
      'ana@example.com',
    );
    await user.type(screen.getByLabelText('Contraseña'), 'Secret123');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await user.click(
      await screen.findByRole('button', {
        name: 'Usar un código de recuperación',
      }),
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Usar la app de autenticación',
      }),
    );
    await user.type(
      await screen.findByLabelText('Código de 6 dígitos'),
      '123456',
    );
    await user.click(screen.getByRole('button', { name: 'Verificar' }));

    await waitFor(() =>
      expect(complete).toHaveBeenCalledWith({ method: 'totp', code: '123456' }),
    );
    expect(await screen.findByText('¡Hola, Ana!')).toBeInTheDocument();
  });

  it('logs out and switches theme from the dock', async () => {
    const provided = services({
      restoreSession: async () => setActiveSession(session),
    });
    render(<App services={provided} />);

    await user.click(
      await screen.findByRole('button', { name: 'Usar tema claro' }),
    );
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('discordia.theme')).toBe('light');

    await user.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(provided.logOut).toHaveBeenCalledTimes(1);
  });

  it('returns to sign-in when the session is cleared elsewhere', async () => {
    const { clearActiveSession } = await import('@discordia/shared');
    render(
      <App
        services={services({
          restoreSession: async () => setActiveSession(session),
        })}
      />,
    );
    await screen.findByRole('navigation', { name: 'Servidores' });
    act(() => clearActiveSession());
    expect(
      await screen.findByRole('button', { name: 'Iniciar sesión' }),
    ).toBeInTheDocument();
  });
});
