import {
  AuthError,
  GoogleLoginError,
  type GoogleLoginHandler,
  type RegisterHandler,
} from '@discordia/shared';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { takeRecoveryCredentials } from '../../platform/recoveryLink';
import { user } from '../../test/user';
import { AuthScreen, type AuthServices } from './AuthScreen';

function services(overrides: Partial<AuthServices> = {}): AuthServices {
  return {
    login: vi.fn(),
    register: vi.fn<RegisterHandler>(async ({ email, username }) => ({
      email,
      displayName: username,
    })),
    recovery: {
      requestPasswordRecovery: vi.fn(async () => undefined),
      resetPassword: vi.fn(async () => undefined),
    },
    ...overrides,
  };
}

async function fillRegistration() {
  await user.type(screen.getByLabelText('Nombre de usuario'), 'ana');
  await user.type(
    screen.getByLabelText('Correo electrónico'),
    'ana@example.com',
  );
  await user.type(screen.getByLabelText('Contraseña'), 'Secret123');
  await user.type(screen.getByLabelText('Repetí la contraseña'), 'Secret123');
}

describe('registration', () => {
  it('creates an account from the register view', async () => {
    const provided = services();
    render(<AuthScreen services={provided} />);
    await user.click(screen.getByRole('button', { name: 'Crear una cuenta' }));
    await screen.findByLabelText('Nombre de usuario');
    await fillRegistration();
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    expect(provided.register).toHaveBeenCalledWith({
      username: 'ana',
      email: 'ana@example.com',
      password: 'Secret123',
    });
  });

  it('blocks resending an unchanged form after a failure', async () => {
    const register = vi.fn<RegisterHandler>(async () => {
      throw new AuthError('email_in_use', 'Ese correo ya está en uso.');
    });
    render(<AuthScreen services={services({ register })} />);
    await user.click(screen.getByRole('button', { name: 'Crear una cuenta' }));
    await screen.findByLabelText('Nombre de usuario');
    await fillRegistration();
    const submit = screen.getByRole('button', { name: 'Crear cuenta' });
    await user.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ya está en uso',
    );
    expect(submit).toBeDisabled();
    await user.type(
      screen.getByLabelText('Correo electrónico'),
      'otra@example.com',
    );
    expect(submit).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Ya tengo una cuenta' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Iniciar sesión' }),
    ).toBeInTheDocument();
  });
});

describe('password recovery', () => {
  it('requests a link and confirms without revealing the account', async () => {
    const provided = services();
    render(<AuthScreen services={provided} />);
    await user.click(
      screen.getByRole('button', { name: 'Olvidé mi contraseña' }),
    );
    const send = await screen.findByRole('button', { name: 'Enviar enlace' });
    await user.type(
      screen.getByLabelText('Correo electrónico'),
      'ana@example.com',
    );
    await user.click(send);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Si ese correo tiene una cuenta',
    );
    expect(provided.recovery.requestPasswordRecovery).toHaveBeenCalledWith(
      'ana@example.com',
    );
    await user.click(
      screen.getByRole('button', { name: 'Ir a iniciar sesión' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Iniciar sesión' }),
    ).toBeInTheDocument();
  });

  it('resets the password with the proof from the link', async () => {
    const provided = services();
    render(
      <AuthScreen
        services={provided}
        resetCredentials={{ resetId: 'r1', token: 't1' }}
      />,
    );
    await user.type(screen.getByLabelText('Contraseña nueva'), 'Secret123');
    await user.type(screen.getByLabelText('Repetí la contraseña'), 'Secret123');
    await user.click(
      screen.getByRole('button', { name: 'Guardar contraseña' }),
    );

    expect(await screen.findByRole('status')).toHaveTextContent(
      'fue actualizada',
    );
    expect(provided.recovery.resetPassword).toHaveBeenCalledWith({
      resetId: 'r1',
      token: 't1',
      newPassword: 'Secret123',
      newPasswordConfirmation: 'Secret123',
    });
  });

  it('offers a new link when the proof is rejected', async () => {
    const recovery = {
      requestPasswordRecovery: vi.fn(async () => undefined),
      resetPassword: vi.fn(async () => {
        throw new AuthError('invalid_recovery_link', 'El enlace ya venció.');
      }),
    };
    render(
      <AuthScreen
        services={services({ recovery })}
        resetCredentials={{ resetId: 'r1', token: 't1' }}
      />,
    );
    await user.type(screen.getByLabelText('Contraseña nueva'), 'Secret123');
    await user.type(screen.getByLabelText('Repetí la contraseña'), 'Secret123');
    await user.click(
      screen.getByRole('button', { name: 'Guardar contraseña' }),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Pedir un enlace nuevo' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Enviar enlace' }),
    ).toBeInTheDocument();
  });

  describe('Android hand-off', () => {
    const android =
      'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
    const handoff = { name: /en la app de Android/ };
    afterEach(() => vi.restoreAllMocks());

    it('is not offered to a desktop browser', () => {
      render(
        <AuthScreen
          services={services()}
          resetCredentials={{ resetId: 'r1', token: 't1' }}
          invitationToken={'a'.repeat(43)}
        />,
      );
      expect(screen.queryByRole('link', handoff)).toBeNull();
    });

    it('passes the recovery proof to the app from an Android browser', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(android);
      render(
        <AuthScreen
          services={services()}
          resetCredentials={{ resetId: 'r1', token: 't1' }}
        />,
      );
      expect(screen.getByRole('link', handoff)).toHaveAttribute(
        'href',
        'discordia://reset-password#reset_id=r1&token=t1',
      );
    });

    it('passes a pending invitation to the app from the sign-in screen', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(android);
      const token = 'a'.repeat(43);
      render(<AuthScreen services={services()} invitationToken={token} />);
      expect(screen.getByRole('link', handoff)).toHaveAttribute(
        'href',
        `discordia://invite#token=${token}`,
      );
    });
  });

  it('takes the proof out of the address bar', () => {
    const replaceState = vi.fn();
    const location = {
      href: 'https://app.test/reset?x=1#reset_id=r1&token=t1',
      pathname: '/reset',
      search: '?x=1',
    } as Location;
    const history = { replaceState } as unknown as History;

    expect(takeRecoveryCredentials(location, history)).toEqual({
      resetId: 'r1',
      token: 't1',
    });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/reset?x=1');
    expect(
      takeRecoveryCredentials(
        { ...location, href: 'https://app.test/#preview' } as Location,
        history,
      ),
    ).toBeUndefined();
    expect(replaceState).toHaveBeenCalledTimes(1);
  });
});

describe('Google sign-in', () => {
  it('hides the button when Google is not configured', () => {
    render(<AuthScreen services={services()} />);
    expect(
      screen.queryByRole('button', { name: 'Continuar con Google' }),
    ).toBeNull();
  });

  it('asks for the Discordia password when the account must be linked', async () => {
    const googleLogin = vi.fn<GoogleLoginHandler>(async ({ linkPassword }) => {
      if (!linkPassword) throw new GoogleLoginError('link_required');
      return { email: 'ana@example.com', displayName: 'Ana' };
    });
    render(<AuthScreen services={services({ googleLogin })} />);
    await user.click(
      screen.getByRole('button', { name: 'Continuar con Google' }),
    );
    await user.type(
      await screen.findByLabelText('Contraseña de Discordia'),
      'Secret123',
    );
    await user.click(screen.getByRole('button', { name: 'Vincular y entrar' }));

    await waitFor(() =>
      expect(googleLogin).toHaveBeenLastCalledWith(
        expect.objectContaining({ linkPassword: 'Secret123' }),
      ),
    );
  });

  it('shows why Google sign-in failed', async () => {
    const googleLogin = vi.fn<GoogleLoginHandler>(async () => {
      throw new GoogleLoginError('registration_required');
    });
    render(<AuthScreen services={services({ googleLogin })} />);
    await user.click(
      screen.getByRole('button', { name: 'Continuar con Google' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('registrate');
  });
});
