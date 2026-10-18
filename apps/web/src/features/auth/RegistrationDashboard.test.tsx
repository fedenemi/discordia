import { StrictMode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getSessionState,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  mockServersAdapter,
  ServerError,
} from '@discordia/shared';
import { App } from '../../App';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { RegistrationEnergyProvider } from './RegistrationEnergy';

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, '', '/register');
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const user = { email: 'assembly@example.test', displayName: 'Assembly' };
const shell = () => document.querySelector('.servers-shell');
function show(
  list = vi.fn().mockResolvedValue({ servers: [], nextCursor: null }),
  invitation = false,
) {
  const register = vi.fn().mockResolvedValue(user);
  const view = render(
    <StrictMode>
      <RegistrationEnergyProvider>
        <App
          login={vi.fn().mockResolvedValue(user)}
          register={register}
          logout={vi.fn()}
          refreshSession={vi.fn()}
          recoveryAdapter={mockAuthAdapter}
          rolesAdapter={testRolesAdapter}
          messagesAdapter={mockChannelMessagesAdapter}
          serversAdapter={{ ...mockServersAdapter, list }}
          initialInviteToken={invitation ? 'a'.repeat(43) : undefined}
          redeemInvitation={vi.fn()}
        />
      </RegistrationEnergyProvider>
    </StrictMode>,
  );
  return { ...view, register, list };
}
async function submit() {
  for (const [label, value] of [
    ['Nombre de usuario', user.displayName],
    ['Correo electrónico', user.email],
    ['Contraseña', 'Password1'],
    ['Confirmar contraseña', 'Password1'],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' })),
  );
}
const advance = async (ms: number) =>
  act(async () => vi.advanceTimersByTime(ms));

describe('registration dashboard assembly', () => {
  it('assembles once without restarting data owners, then releases interaction and focuses the heading', async () => {
    const { register, list } = show();
    await submit();
    expect(getSessionState().user).toEqual(user);
    await advance(1599);
    expect(shell()).toBeNull();
    await advance(1);
    expect(shell()).toHaveAttribute('data-dashboard-reveal', 'waiting');
    const reads = list.mock.calls.length;
    await advance(799);
    expect(shell()).toHaveAttribute('data-dashboard-reveal', 'waiting');
    await advance(1);
    expect(shell()).toHaveAttribute('data-dashboard-reveal', 'assembling');
    await advance(400);
    expect(document.querySelector('.registration-burst')).toBeNull();
    expect(shell()?.closest('[inert]')).not.toBeNull();
    await advance(600);
    expect(shell()).toHaveAttribute('data-dashboard-reveal', 'complete');
    expect(shell()?.closest('[inert]')).toBeNull();
    expect(document.activeElement).toBe(
      document.querySelector('[data-dashboard-heading]'),
    );
    expect(list).toHaveBeenCalledTimes(reads);
    expect(register).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole('button', { name: 'Expandir barra lateral' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
    await act(async () => {
      window.history.replaceState(null, '', '/home');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(shell()).not.toHaveAttribute('data-dashboard-reveal');
  });

  it.each(['empty', 'populated', 'loading', 'error'] as const)(
    'reveals the actual %s state without waiting for data',
    async (state) => {
      const list =
        state === 'loading'
          ? vi.fn(() => new Promise(() => {}))
          : state === 'error'
            ? vi.fn().mockRejectedValue(new ServerError('Sin conexión'))
            : vi.fn().mockResolvedValue({
                servers:
                  state === 'populated'
                    ? [{ id: 'server-1', name: 'Comunidad', iconUrl: null }]
                    : [],
                nextCursor: null,
              });
      show(list);
      await submit();
      await advance(3400);
      expect(shell()).toHaveAttribute('data-dashboard-reveal', 'complete');
      expect(shell()?.closest('[inert]')).toBeNull();
      expect(
        within(screen.getByRole('main')).getByRole('heading', {
          name: 'Empezá a conversar',
        }),
      ).toBeInTheDocument();
      const rail = within(screen.getByRole('complementary'));
      if (state === 'populated')
        expect(
          rail.getByRole('button', { name: 'Ir a Comunidad' }),
        ).toBeInTheDocument();
      if (state === 'loading')
        expect(rail.getByRole('status')).toHaveTextContent(
          'Cargando servidores',
        );
      if (state === 'error')
        expect(
          rail.getByRole('button', { name: 'Reintentar cargar servidores' }),
        ).toBeInTheDocument();
      if (state === 'empty')
        expect(rail.getByRole('status')).toHaveTextContent('Sin servidores');
    },
  );

  it('preserves invitation confirmation without arming a later dashboard reveal', async () => {
    show(undefined, true);
    await submit();
    await advance(1600);
    expect(window.location.pathname).toBe('/invite');
    expect(
      screen.getByRole('heading', { name: 'Unirte a un servidor' }),
    ).toBeInTheDocument();
    await advance(1800);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' })),
    );
    expect(shell()).not.toHaveAttribute('data-dashboard-reveal');
  });

  it.each([0, 2600])(
    'settles immediately when reduced motion is enabled at %i ms',
    async (elapsed) => {
      let reduced = elapsed === 0;
      const changes = new Set<() => void>();
      vi.stubGlobal('matchMedia', (query: string) => ({
        get matches() {
          return query.includes('prefers-reduced-motion') && reduced;
        },
        addEventListener: (_name: string, listener: () => void) => {
          if (query.includes('prefers-reduced-motion')) changes.add(listener);
        },
        removeEventListener: (_name: string, listener: () => void) =>
          changes.delete(listener),
      }));
      show();
      await submit();
      if (elapsed) {
        await advance(elapsed);
        act(() => {
          reduced = true;
          changes.forEach((change) => change());
        });
      }
      expect(window.location.pathname).toBe('/home');
      expect(shell()).not.toHaveAttribute('data-dashboard-reveal');
      expect(shell()?.closest('[inert]')).toBeNull();
      expect(document.querySelector('.registration-burst')).toBeNull();
      await advance(4000);
      expect(shell()).not.toHaveAttribute('data-dashboard-reveal');
    },
  );

  it('cancels pending navigation on route interruption and removes timers on unmount', async () => {
    const view = show();
    await submit();
    act(() => {
      window.history.replaceState(null, '', '/login');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await advance(4000);
    expect(window.location.pathname).toBe('/login');
    expect(document.querySelector('.registration-burst')).toBeNull();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
