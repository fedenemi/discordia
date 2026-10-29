import { expandServerRail } from '../../test/serverManagement';
import { testRolesAdapter } from '../../test/rolesAdapter';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  clearActiveSession,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  setAuthenticatedUser,
  setActiveSession,
  type OwnProfile,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { vi } from 'vitest';
import { App } from '../../App';

const user = { displayName: 'Alex', email: 'alex@example.test' };
const profile: OwnProfile = {
  displayName: 'Alex',
  avatarUrl: '/example-avatar.png',
  description: 'Una comunidad para compartir.',
  registeredAt: '2026-09-01',
};
function openProfile(
  reader: ProfileReader = vi.fn().mockResolvedValue(profile),
  logout = vi.fn().mockResolvedValue(undefined),
  updater: ProfileUpdater = vi.fn().mockImplementation(async (input) => ({
    ...profile,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
  })),
) {
  return render(
    <App
      rolesAdapter={testRolesAdapter}
      messagesAdapter={mockChannelMessagesAdapter}
      login={vi.fn().mockResolvedValue(user)}
      register={vi.fn().mockResolvedValue(user)}
      logout={logout}
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      recoveryAdapter={mockAuthAdapter}
      profileReader={reader}
      profileUpdater={updater}
    />,
  );
}
beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/profile');
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

it('shows the profile, accessible focus and authoritative data source', async () => {
  openProfile();
  expect(screen.getByRole('status')).toHaveTextContent('Cargando tu perfil');
  expect(screen.getByRole('heading', { name: 'Editar perfil' })).toHaveFocus();
  expect(
    await screen.findByRole('heading', { name: 'Alex' }),
  ).toBeInTheDocument();
  expect(screen.getByText('Una comunidad para compartir.')).toBeInTheDocument();
  expect(screen.getByText('1 de septiembre de 2026')).toBeInTheDocument();

  expect(screen.getByRole('button', { name: 'Editar perfil' })).toBeEnabled();
  fireEvent.error(screen.getByRole('img', { name: 'Foto de Alex' }));
  expect(
    screen.getByRole('img', { name: 'Avatar de Alex' }),
  ).toBeInTheDocument();
});

it('edits text and avatar and immediately renders the saved profile', async () => {
  const updated = {
    ...profile,
    displayName: 'Alex Actualizado',
    description: 'Nueva descripción',
    avatarUrl: '/updated-avatar.png',
  };
  const updater = vi.fn().mockImplementation(async () => {
    setAuthenticatedUser({ ...user, displayName: updated.displayName });
    return updated;
  });
  const reader = vi.fn().mockResolvedValue(profile);
  openProfile(reader, undefined, updater);
  await screen.findByRole('heading', { name: 'Alex' });

  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Nombre'), {
    target: { value: ' Alex Actualizado ' },
  });
  fireEvent.change(screen.getByLabelText('Descripción'), {
    target: { value: 'Nueva descripción' },
  });
  const avatar = new File(['image'], 'avatar.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Seleccionar foto de perfil'), {
    target: { files: [avatar] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

  await waitFor(() =>
    expect(document.querySelector('dialog')).toHaveAttribute(
      'data-state',
      'closed',
    ),
  );
  expect(updater).toHaveBeenCalledWith({
    displayName: 'Alex Actualizado',
    description: 'Nueva descripción',
    avatar: { data: avatar, fileName: 'avatar.png' },
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  reader.mockResolvedValue(updated);
  expandServerRail();
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  expect(await screen.findByLabelText('Nombre')).toHaveValue(
    'Alex Actualizado',
  );
});

it('shows field validation without submitting invalid profile data', async () => {
  const updater = vi.fn();
  openProfile(undefined, undefined, updater);
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Nombre'), {
    target: { value: ' ' },
  });
  fireEvent.change(screen.getByLabelText('Descripción'), {
    target: { value: 'x'.repeat(501) },
  });
  fireEvent.change(screen.getByLabelText('Seleccionar foto de perfil'), {
    target: {
      files: [new File(['text'], 'avatar.txt', { type: 'text/plain' })],
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

  expect(await screen.findByText('Ingresá un nombre.')).toBeInTheDocument();
  expect(screen.getByText('Usá hasta 500 caracteres.')).toBeInTheDocument();
  expect(
    screen.getByText('Elegí una imagen JPG, PNG o WebP.'),
  ).toBeInTheDocument();
  expect(updater).not.toHaveBeenCalled();
});

it('retains edited values and hides private details after a save failure', async () => {
  const updater = vi.fn().mockRejectedValue(new Error('private detail'));
  openProfile(undefined, undefined, updater);
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Descripción'), {
    target: { value: 'Cambio pendiente' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

  expect(
    await screen.findByText(
      'No pudimos guardar el perfil. Intentá nuevamente.',
    ),
  ).toBeInTheDocument();
  expect(screen.getByLabelText('Descripción')).toHaveValue('Cambio pendiente');
  expect(screen.queryByText('private detail')).not.toBeInTheDocument();
});

it.each([null, 'invalid-date'])(
  'handles missing description, avatar and date %s',
  async (registeredAt) => {
    openProfile(
      vi.fn().mockResolvedValue({
        ...profile,
        displayName: '',
        description: ' ',
        avatarUrl: null,
        registeredAt,
      }),
    );
    expect(
      await screen.findByText('Todavía no agregaste una descripción.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Fecha no disponible')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Avatar de/ })).toBeInTheDocument();
  },
);

it('provides a safe error and successful retry', async () => {
  const reader = vi.fn().mockRejectedValue(new Error('secret detail'));
  openProfile(reader);
  const retry = await screen.findByRole('button', { name: 'Reintentar' });
  const calls = reader.mock.calls.length;
  reader.mockResolvedValue(profile);
  fireEvent.click(retry);
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(screen.queryByText('secret detail')).not.toBeInTheDocument();
  expect(
    await screen.findByRole('heading', { name: 'Alex' }),
  ).toBeInTheDocument();
  expect(reader).toHaveBeenCalledTimes(calls + 1);
});

it.each(['', '#server/remembered'])(
  'returns to the selected workspace after profile: %s',
  async (hash) => {
    window.history.replaceState(null, '', '/home' + hash);
    openProfile();
    expandServerRail();
    fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
    expect(window.location.pathname).toBe('/profile');
    await screen.findByLabelText('Nombre');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/home');
    expect(window.location.hash).toBe(hash);
    if (hash) expect(screen.queryByText('Empezá a conversar')).toBeNull();
    else
      expect(
        screen.getByRole('heading', { name: 'Empezá a conversar' }),
      ).toBeInTheDocument();
    window.history.replaceState(null, '', '/profile');
    fireEvent.popState(window);
    expect(
      screen.getByRole('heading', { name: 'Editar perfil' }),
    ).toBeInTheDocument();
  },
);

it('protects direct profile access without a session', () => {
  clearActiveSession();
  const reader = vi.fn();
  openProfile(reader);
  expect(
    screen.getByRole('heading', { name: 'Tu gente te espera.' }),
  ).toBeInTheDocument();
  expect(reader).not.toHaveBeenCalled();
});

it('keeps the session on logout failure and clears it after successful retry', async () => {
  const logout = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined);
  openProfile(undefined, logout);
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
  fireEvent.transitionEnd(document.querySelector('dialog')!, {
    propertyName: 'opacity',
  });
  expandServerRail();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  expect(
    screen.getByRole('button', { name: 'Cerrando sesión…' }),
  ).toBeDisabled();
  expect(
    await screen.findByText('No pudimos cerrar la sesión. Intentá nuevamente.'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(
    screen.queryByRole('heading', { name: 'Editar perfil' }),
  ).not.toBeInTheDocument();
  window.history.replaceState(null, '', '/profile');
  fireEvent.popState(window);
  expect(
    screen.getByRole('heading', { name: 'Tu gente te espera.' }),
  ).toBeInTheDocument();
});

it('discards a late profile response after logout', async () => {
  let finish!: (value: OwnProfile) => void;
  const pending = new Promise<OwnProfile>((resolve) => {
    finish = resolve;
  });
  openProfile(() => pending);
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
  fireEvent.transitionEnd(document.querySelector('dialog')!, {
    propertyName: 'opacity',
  });
  expandServerRail();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  await act(async () => {
    finish(profile);
    await pending;
  });
  expect(screen.queryByText(profile.description!)).not.toBeInTheDocument();
});

it('retains session refresh and returns to login on expiry', async () => {
  vi.useFakeTimers();
  setActiveSession({
    accessToken: 'test',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 61_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 100_000).toISOString(),
    identity: {
      userId: 'test-user',
      sessionId: 'test-session',
      isStaff: false,
    },
  });
  const refresh = vi.fn().mockRejectedValue(new Error('expired'));
  render(
    <App
      rolesAdapter={testRolesAdapter}
      messagesAdapter={mockChannelMessagesAdapter}
      login={vi.fn()}
      register={vi.fn()}
      logout={vi.fn()}
      refreshSession={refresh}
      recoveryAdapter={mockAuthAdapter}
      profileReader={vi.fn().mockResolvedValue(profile)}
    />,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(window.location.pathname).toBe('/login');
  expect(
    screen.queryByRole('heading', { name: 'Editar perfil' }),
  ).not.toBeInTheDocument();
});

it('refreshes the account photo after an avatar-only save and keeps image fallback', async () => {
  let current = profile;
  const reader = vi.fn(async () => current);
  const updater = vi.fn(async () => {
    current = { ...profile, avatarUrl: '/saved-photo.png' };
    return current;
  });
  const view = openProfile(reader, undefined, updater);
  await screen.findByRole('heading', { name: 'Alex' });
  await waitFor(() =>
    expect(document.querySelector('.rail-user-icon img')).toHaveAttribute(
      'src',
      profile.avatarUrl,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Seleccionar foto de perfil'), {
    target: {
      files: [new File(['image'], 'photo.png', { type: 'image/png' })],
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() =>
    expect(document.querySelector('.rail-user-icon img')).toHaveAttribute(
      'src',
      '/saved-photo.png',
    ),
  );
  expect(updater).toHaveBeenCalledOnce();
  expect(updater.mock.calls[0]).toHaveLength(1);
  const photo = document.querySelector('.rail-user-icon img')!;
  fireEvent.error(photo);
  expect(document.querySelector('.rail-user-icon img')).toBeNull();
  expect(document.querySelector('.rail-user-icon svg')).not.toBeNull();
  view.unmount();
  current = { ...profile, avatarUrl: null };
  window.history.replaceState(null, '', '/profile');
  openProfile(reader);
  await screen.findByRole('heading', { name: 'Alex' });
  expect(document.querySelector('.rail-user-icon img')).toBeNull();
  expect(document.querySelector('.rail-user-icon svg')).not.toBeNull();
});

it('saves, displays and clears custom status using the profile editor', async () => {
  let current: OwnProfile = profile;
  const reader: ProfileReader = async () => current;
  const updater: ProfileUpdater = vi.fn(async (input) => {
    current = {
      ...current,
      customStatus: input.customStatus ?? current.customStatus,
    };
    return current;
  });
  function reopen() {
    cleanup();
    window.history.replaceState(null, '', '/profile');
    openProfile(reader, undefined, updater);
  }
  reopen();
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Estado personalizado'), {
    target: { value: 'Estudiando' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() =>
    expect(updater).toHaveBeenCalledWith({ customStatus: 'Estudiando' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  reopen();
  await screen.findByText('Estudiando');
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  fireEvent.change(screen.getByLabelText('Estado personalizado'), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() =>
    expect(updater).toHaveBeenLastCalledWith({ customStatus: '' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  reopen();
  await screen.findByRole('heading', { name: 'Alex' });
  expect(screen.queryByText('Estudiando')).not.toBeInTheDocument();
});
