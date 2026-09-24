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
  setAuthenticatedUser,
  setActiveSession,
  type OwnProfile,
  type ProfileReader,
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
) {
  return render(
    <App
      login={vi.fn().mockResolvedValue(user)}
      register={vi.fn().mockResolvedValue(user)}
      logout={logout}
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      profileReader={reader}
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

it('shows the profile, accessible focus, example disclosure without unavailable editing', async () => {
  openProfile();
  expect(screen.getByRole('status')).toHaveTextContent('Cargando tu perfil');
  expect(screen.getByRole('heading', { name: 'Mi perfil' })).toHaveFocus();
  expect(
    await screen.findByRole('heading', { name: 'Alex' }),
  ).toBeInTheDocument();
  expect(screen.getByText('Una comunidad para compartir.')).toBeInTheDocument();
  expect(screen.getByText('1 de septiembre de 2026')).toBeInTheDocument();
  expect(screen.getByText(/Vista de demostración/)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Editar perfil' }),
  ).not.toBeInTheDocument();
  fireEvent.error(screen.getByRole('img', { name: 'Foto de Alex' }));
  expect(
    screen.getByRole('img', { name: 'Avatar de ejemplo de Alex' }),
  ).toBeInTheDocument();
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
    expect(screen.getByRole('img')).toHaveTextContent('?');
  },
);

it('provides a safe error and successful retry', async () => {
  const reader = vi
    .fn()
    .mockRejectedValueOnce(new Error('secret detail'))
    .mockResolvedValueOnce(profile);
  openProfile(reader);
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(screen.queryByText('secret detail')).not.toBeInTheDocument();
  expect(
    await screen.findByRole('heading', { name: 'Alex' }),
  ).toBeInTheDocument();
  expect(reader).toHaveBeenCalledTimes(2);
});

it('navigates home, profile and browser history', async () => {
  window.history.replaceState(null, '', '/home');
  openProfile();
  fireEvent.click(screen.getByRole('button', { name: 'Mi perfil' }));
  expect(window.location.pathname).toBe('/profile');
  await screen.findByRole('heading', { name: 'Alex' });
  expect(screen.getByRole('button', { name: 'Mi perfil' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mis servidores' }));
  expect(window.location.pathname).toBe('/home');
  expect(
    screen.getByRole('button', { name: 'Mis servidores' }),
  ).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('button', { name: 'Mi perfil' }));
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: '← Volver al inicio' }));
  expect(window.location.pathname).toBe('/home');
  expect(
    screen.getByRole('heading', { name: 'Mis servidores' }),
  ).toBeInTheDocument();
  window.history.replaceState(null, '', '/profile');
  fireEvent.popState(window);
  expect(
    screen.getByRole('heading', { name: 'Mi perfil' }),
  ).toBeInTheDocument();
});

it('protects direct profile access without a session', () => {
  clearActiveSession();
  const reader = vi.fn();
  openProfile(reader);
  expect(
    screen.getByRole('heading', { name: 'Discordia' }),
  ).toBeInTheDocument();
  expect(reader).not.toHaveBeenCalled();
});

it('keeps the profile on logout failure and clears it after successful retry', async () => {
  const logout = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined);
  openProfile(undefined, logout);
  await screen.findByRole('heading', { name: 'Alex' });
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  expect(screen.getByRole('button', { name: 'Cerrando…' })).toBeDisabled();
  expect(
    await screen.findByText('No pudimos cerrar la sesión. Intentá nuevamente.'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(
    screen.queryByRole('heading', { name: 'Mi perfil' }),
  ).not.toBeInTheDocument();
  window.history.replaceState(null, '', '/profile');
  fireEvent.popState(window);
  expect(
    screen.getByRole('heading', { name: 'Discordia' }),
  ).toBeInTheDocument();
});

it('discards a late profile response after logout', async () => {
  let finish!: (value: OwnProfile) => void;
  const pending = new Promise<OwnProfile>((resolve) => {
    finish = resolve;
  });
  openProfile(() => pending);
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
      login={vi.fn()}
      register={vi.fn()}
      logout={vi.fn()}
      refreshSession={refresh}
      profileReader={vi.fn().mockResolvedValue(profile)}
    />,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(window.location.pathname).toBe('/login');
  expect(
    screen.queryByRole('heading', { name: 'Mi perfil' }),
  ).not.toBeInTheDocument();
});
