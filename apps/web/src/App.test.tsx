import {
  expandServerRail,
  openServerManagement,
} from './test/serverManagement';
import { testRolesAdapter } from './test/rolesAdapter';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  AuthError,
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  clearActiveSession,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  type PasswordRecoveryAdapter,
  setActiveSession,
  setAuthenticatedUser,
  type ServersAdapter,
  InvitationJoinError,
  mockServersAdapter,
  type RolesAdapter,
  type RoleMembersAdapter,
} from '@discordia/shared';
import { vi } from 'vitest';
import { useEffect } from 'react';

import { App } from './App';
import {
  defaultRole,
  serverId,
  session,
} from '../../../packages/shared/src/roles/testFixtures';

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

const acceptedLoginUser = {
  email: 'login@example.test',
  displayName: 'Test User',
};

function enterLoginCredentials() {
  fill('Correo electrónico', acceptedLoginUser.email);
  fill('Contraseña', 'entered-password');
}

function renderApp(login = mockAuthAdapter.login) {
  return render(
    <App
      rolesAdapter={testRolesAdapter}
      messagesAdapter={mockChannelMessagesAdapter}
      login={login}
      register={mockAuthAdapter.register}
      logout={() => Promise.resolve()}
      refreshSession={() => Promise.resolve()}
      recoveryAdapter={mockAuthAdapter}
    />,
  );
}

it('recovers withdrawn server metadata after a confirmed invitation rejoin', async () => {
  setActiveSession({
    ...session,
    accessTokenExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  });
  setAuthenticatedUser(acceptedLoginUser);
  window.history.replaceState(null, '', `/invite#token=${'r'.repeat(43)}`);
  const detail = {
    id: serverId,
    name: 'Rejoined community',
    settingsVersion: '1',
    ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    orderVersion: '1',
    categories: [],
    channels: [],
  };
  const serversAdapter = {
    ...mockServersAdapter,
    list: vi.fn().mockResolvedValue({ servers: [detail], nextCursor: null }),
    open: vi.fn().mockResolvedValue(detail),
  };
  function WithdrawBeforeJoin() {
    const { coordinator } = useServerMetadataSession();
    useEffect(() => coordinator?.withdraw(serverId), [coordinator]);
    return null;
  }
  render(
    <ServerMetadataSessionProvider adapter={serversAdapter}>
      <WithdrawBeforeJoin />
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={serversAdapter}
        redeemInvitation={vi.fn().mockResolvedValue({ serverId, joined: true })}
      />
    </ServerMetadataSessionProvider>,
  );
  click('Confirmar ingreso');
  expect(
    await screen.findByRole('heading', { name: 'Rejoined community' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByText('Este servidor no está disponible.'),
  ).not.toBeInTheDocument();
});

describe('Web authentication journey', () => {
  it('starts login empty and validates untouched fields without calling login', () => {
    const login = vi.fn();
    renderApp(login);

    expect(
      (screen.getByLabelText('Correo electrónico') as HTMLInputElement)
        .value === '',
    ).toBe(true);
    expect(
      (screen.getByLabelText('Contraseña') as HTMLInputElement).value === '',
    ).toBe(true);

    click('Iniciar sesión');

    expect(
      screen.getByText('Ingresá tu correo electrónico.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ingresá tu contraseña.')).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });

  it('continues an invitation after login, confirms joining, and opens the server', async () => {
    const token = 'a'.repeat(43);
    const serverId = '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c';
    const redeemInvitation = vi
      .fn()
      .mockResolvedValue({ serverId, joined: true });
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
      create: vi.fn(),
      createCategory: vi.fn(),
      createChannel: vi.fn(),
      updateChannel: vi.fn(),
      moveChannel: vi.fn(),
      reorderNavigation: vi.fn(),
      deleteChannel: vi.fn(),
      open: vi.fn().mockResolvedValue({
        id: serverId,
        name: 'La Taberna',
        ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        orderVersion: '1',
        canDeleteChannels: false,
        categories: [],
        channels: [
          {
            id: 'channel-1',
            name: 'general',
            kind: 'text',
            position: 0,
            version: 1,
          },
        ],
      }),
    };
    window.history.replaceState(null, '', `/invite#token=${token}`);
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={vi.fn().mockResolvedValue(acceptedLoginUser)}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={serversAdapter}
        redeemInvitation={redeemInvitation}
      />,
    );
    expect(window.location.hash).toBe('');
    expect(
      screen.getByText('Iniciá sesión para confirmar tu ingreso al servidor.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Abrir en Android' }),
    ).toHaveAttribute('href', `discordia://invite#token=${token}`);
    enterLoginCredentials();
    click('Iniciar sesión');
    expect(
      await screen.findByRole('heading', { name: 'Unirte a un servidor' }),
    ).toBeInTheDocument();
    expect(redeemInvitation).not.toHaveBeenCalled();
    click('Confirmar ingreso');
    expect(
      await screen.findByRole('heading', { name: 'La Taberna' }),
    ).toBeInTheDocument();
    expect(redeemInvitation).toHaveBeenCalledWith(
      token,
      expect.any(AbortSignal),
    );
    expect(window.location.pathname).toBe('/home');
    expect(window.location.hash).toBe(`#server/${serverId}`);
  });

  it('shows a safe rejection and does not redeem an invalid fragment', async () => {
    const redeemInvitation = vi
      .fn()
      .mockRejectedValue(new InvitationJoinError('unavailable'));
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    window.history.replaceState(null, '', `/invite#token=${'b'.repeat(43)}`);
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        redeemInvitation={redeemInvitation}
      />,
    );
    click('Confirmar ingreso');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La invitación no está disponible',
    );
    expect(window.location.hash).toBe('');
    cleanup();
    clearActiveSession();
    window.history.replaceState(null, '', '/invite#token=bad');
    renderApp();
    expect(
      screen.getByRole('heading', { name: 'Invitación no válida' }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('returns from registration to confirmation and lets a visitor abandon the link', async () => {
    window.history.replaceState(null, '', `/invite#token=${'c'.repeat(43)}`);
    const redeemInvitation = vi.fn();
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        redeemInvitation={redeemInvitation}
      />,
    );
    click('Registrarse');
    fill('Nombre de usuario', 'Nueva persona');
    fill('Correo electrónico', 'new@example.test');
    fill('Contraseña', 'Password1');
    fill('Confirmar contraseña', 'Password1');
    click('Crear cuenta');
    expect(
      await screen.findByRole('heading', { name: 'Unirte a un servidor' }),
    ).toBeInTheDocument();
    expect(redeemInvitation).not.toHaveBeenCalled();
    click('Cancelar');
    expect(window.location.pathname).toBe('/home');
    expect(
      screen.getByRole('heading', { name: 'Empezá a conversar' }),
    ).toBeInTheDocument();
  });

  it('drops a pending invitation result when the login changes', async () => {
    const session = {
      accessToken: 'access-1',
      tokenType: 'Bearer' as const,
      accessTokenExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      sessionExpiresAt: new Date(
        Date.now() + 7 * 24 * 60 * 60_000,
      ).toISOString(),
      identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
    };
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    setActiveSession(session);
    window.history.replaceState(null, '', `/invite#token=${'d'.repeat(43)}`);
    let finish!: (value: { serverId: string; joined: boolean }) => void;
    const redeemInvitation = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        redeemInvitation={redeemInvitation}
      />,
    );
    click('Confirmar ingreso');
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'login-2' },
      }),
    );
    expect(
      screen.getByRole('heading', { name: 'Invitación no válida' }),
    ).toBeInTheDocument();
    await act(async () =>
      finish({
        serverId: '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c',
        joined: true,
      }),
    );
    expect(window.location.pathname).toBe('/invite');
  });
  it('identifies the client and signs in and out with the shared session', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={vi.fn().mockResolvedValue(acceptedLoginUser)}
        register={mockAuthAdapter.register}
        logout={logout}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
    enterLoginCredentials();
    click('Iniciar sesión');
    expect(screen.getByRole('button', { name: 'Ingresando…' })).toBeDisabled();
    expect(
      await screen.findByRole('heading', { name: 'Empezá a conversar' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/home');
    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).toBeNull();
    expandServerRail();
    click('Cerrar sesión');
    await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    expect(
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    fireEvent.popState(window, {});
  });

  it('retains values and shows field and service errors', async () => {
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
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
    expect(
      (screen.getByLabelText('Contraseña') as HTMLInputElement).value ===
        'wrong',
    ).toBe(true);
  });

  it('registers a user and displays that identity in Home', async () => {
    renderApp();
    click('Registrarse');
    click('Crear cuenta');
    expect(screen.getByRole('button', { name: 'Crear cuenta' })).toBeDisabled();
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
      await screen.findByRole('heading', { name: 'Empezá a conversar' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expandir barra lateral' }),
    ).toBeInTheDocument();
  });

  it('uses the server adapter provided by the composition root', async () => {
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({
        servers: [
          {
            id: 'server-from-gateway',
            name: 'Servidor integrado',
            ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          },
        ],
        nextCursor: null,
      }),
      create: vi.fn(),
      open: vi.fn(),
      createCategory: vi.fn(),
      createChannel: vi.fn(),
      updateChannel: vi.fn(),
      moveChannel: vi.fn(),
      reorderNavigation: vi.fn(),
      deleteChannel: vi.fn(),
    };
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={vi.fn().mockResolvedValue(acceptedLoginUser)}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={serversAdapter}
      />,
    );

    enterLoginCredentials();
    click('Iniciar sesión');

    expect(
      await screen.findByRole('button', { name: 'Ir a Servidor integrado' }),
    ).toBeInTheDocument();
    expect(serversAdapter.list).toHaveBeenCalledOnce();
  });

  it('discards a pending deletion when a different login session replaces the view', async () => {
    const session = {
      accessToken: 'access-1',
      tokenType: 'Bearer' as const,
      accessTokenExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      sessionExpiresAt: new Date(
        Date.now() + 7 * 24 * 60 * 60_000,
      ).toISOString(),
      identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
    };
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    setActiveSession(session);
    window.history.replaceState(null, '', '/home#server/server-1');
    let finish!: () => void;
    const serversAdapter: ServersAdapter = {
      list: vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
      open: vi.fn().mockResolvedValue({
        id: 'server-1',
        name: 'La Taberna',
        ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        orderVersion: '1',
        canDeleteChannels: true,
        categories: [],
        channels: [
          {
            id: 'channel-1',
            name: 'general',
            kind: 'text',
            position: 0,
            version: 1,
          },
        ],
      }),
      create: vi.fn(),
      createCategory: vi.fn(),
      createChannel: vi.fn(),
      updateChannel: vi.fn(),
      moveChannel: vi.fn(),
      reorderNavigation: vi.fn(),
      deleteChannel: vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={serversAdapter}
      />,
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    openServerManagement('Canales');
    click('Eliminar canal de texto general');
    fireEvent.change(screen.getByLabelText('Escribí general para confirmar'), {
      target: { value: 'general' },
    });
    click('Eliminar canal');
    act(() =>
      setActiveSession({
        ...session,
        accessToken: 'access-2',
        identity: { ...session.identity, sessionId: 'login-2' },
      }),
    );
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => finish());
    expect(screen.queryByText(/Canal general retirado/)).toBeNull();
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
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
  });

  it('requests recovery with generic feedback and no simulated link', async () => {
    renderApp();
    click('¿Olvidé mi contraseña?');
    click('Enviar enlace');
    expect(
      screen.getByText('Ingresá tu correo electrónico.'),
    ).toBeInTheDocument();
    fill('Correo electrónico', 'user@example.test');
    click('Enviar enlace');
    await screen.findByText(/Si existe una cuenta asociada/);
    expect(
      screen.queryByRole('button', { name: 'Probar enlace de recuperación' }),
    ).not.toBeInTheDocument();
  });

  it('consumes a recovery fragment and resets the password', async () => {
    const recoveryAdapter: PasswordRecoveryAdapter = {
      requestPasswordRecovery: vi.fn(),
      resetPassword: vi.fn().mockResolvedValue(undefined),
    };
    window.history.replaceState(
      null,
      '',
      '/password-recovery#reset_id=reset-1&token=secret-token',
    );
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={recoveryAdapter}
      />,
    );

    expect(window.location.hash).toBe('');
    expect(
      screen.getByRole('link', { name: 'Abrir en la app de Android' }),
    ).toHaveAttribute(
      'href',
      'discordia://reset-password#reset_id=reset-1&token=secret-token',
    );
    click('Actualizar contraseña');
    expect(screen.getByText('Ingresá una contraseña.')).toBeInTheDocument();
    fill('Nueva contraseña', 'Password1');
    fill('Confirmar contraseña', 'Password1');
    click('Actualizar contraseña');
    await screen.findByText('Tu contraseña fue actualizada.');
    expect(recoveryAdapter.resetPassword).toHaveBeenCalledWith({
      resetId: 'reset-1',
      token: 'secret-token',
      newPassword: 'Password1',
      newPasswordConfirmation: 'Password1',
    });
    click('Iniciar sesión');
    expect(
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
  });

  it('offers a fresh request for missing and expired recovery proof', async () => {
    window.history.replaceState(null, '', '/reset-password');
    renderApp();
    expect(
      screen.getByRole('heading', { name: 'Enlace no válido' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Abrir en la app de Android' }),
    ).not.toBeInTheDocument();
    click('Solicitar otro enlace');
    expect(window.location.pathname).toBe('/recover');
    cleanup();

    const expired: PasswordRecoveryAdapter = {
      requestPasswordRecovery: vi.fn(),
      resetPassword: vi
        .fn()
        .mockRejectedValue(
          new AuthError(
            'invalid_recovery_link',
            'El enlace de recuperación no es válido o ya venció.',
          ),
        ),
    };
    window.history.replaceState(
      null,
      '',
      '/password-recovery#reset_id=expired&token=used',
    );
    render(
      <App
        rolesAdapter={testRolesAdapter}
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={expired}
      />,
    );
    fill('Nueva contraseña', 'Password1');
    fill('Confirmar contraseña', 'Password1');
    click('Actualizar contraseña');
    expect(
      await screen.findByText(
        'El enlace de recuperación no es válido o ya venció.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Abrir en la app de Android' }),
    ).not.toBeInTheDocument();
    click('Solicitar otro enlace');
    expect(window.location.pathname).toBe('/recover');
  });

  it('supports returning from recovery before and after submitting', async () => {
    renderApp();
    click('¿Olvidé mi contraseña?');
    click('Volver al inicio de sesión');
    expect(
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
    click('¿Olvidé mi contraseña?');
    fill('Correo electrónico', 'user@example.test');
    click('Enviar enlace');
    await screen.findByText(/Si existe una cuenta asociada/);
    click('Volver al inicio de sesión');
    expect(
      screen.getByRole('heading', { name: 'Tu gente te espera.' }),
    ).toBeInTheDocument();
  });

  it.each(['/home', '/unknown'])(
    'protects or normalizes direct route %s',
    (path) => {
      window.history.replaceState(null, '', path);
      render(
        <App
          rolesAdapter={testRolesAdapter}
          messagesAdapter={mockChannelMessagesAdapter}
          login={mockAuthAdapter.login}
          register={mockAuthAdapter.register}
          logout={() => Promise.resolve()}
          refreshSession={() => Promise.resolve()}
          recoveryAdapter={mockAuthAdapter}
        />,
      );
      expect(
        screen.getByRole('heading', { name: 'Tu gente te espera.' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Cerrar sesión' }),
      ).not.toBeInTheDocument();
    },
  );
  it('responds to browser history navigation', async () => {
    renderApp();
    window.history.pushState(null, '', '/recover');
    fireEvent.popState(window);
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Recuperar acceso' }),
      ).toBeInTheDocument(),
    );
  });
});

describe('Web default-role App composition (DIS-188)', () => {
  it('forwards the roles adapter from App through server navigation to the setting', async () => {
    setAuthenticatedUser(acceptedLoginUser);
    setActiveSession({
      ...session,
      accessTokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    window.history.replaceState(null, '', '/home#server/' + serverId);
    const rolesAdapter: RolesAdapter & RoleMembersAdapter = {
      list: vi
        .fn()
        .mockResolvedValue({ roles: [defaultRole], nextCursor: null }),
      create: vi.fn(),
      replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
      selectDefault: vi.fn(),
      delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
      listMembers: vi
        .fn<RoleMembersAdapter['listMembers']>()
        .mockResolvedValue({ members: [], nextCursor: null }),
    };
    const serversAdapter = {
      ...mockServersAdapter,
      open: vi.fn().mockResolvedValue({
        id: serverId,
        name: 'Role setting server',
        ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        orderVersion: '1',
        canDeleteChannels: false,
        categories: [],
        channels: [],
      }),
    };
    render(
      <App
        messagesAdapter={mockChannelMessagesAdapter}
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={() => Promise.resolve()}
        refreshSession={() => Promise.resolve()}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={serversAdapter}
        rolesAdapter={rolesAdapter}
      />,
    );
    await screen.findByRole('heading', { name: 'Role setting server' });
    openServerManagement('Roles y permisos');
    await screen.findByRole('button', { name: /^Miembros y permisos/ });
    expect(screen.getByText('Rol por defecto')).toBeInTheDocument();
    expect(rolesAdapter.list).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    click('Volver a los canales');
    expect(
      screen.queryByRole('region', { name: 'Catálogo de roles' }),
    ).toBeNull();
  });
});
