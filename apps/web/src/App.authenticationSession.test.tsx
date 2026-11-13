import { StrictMode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  createGatewayLogin,
  createGatewayRegistration,
  getActiveSession,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  mockServersAdapter,
  UserBlocksProvider,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { App } from './App';
import { RegistrationEnergyProvider } from './features/auth/RegistrationEnergy';
import { testRolesAdapter } from './test/rolesAdapter';

const blocks: UserBlocksAdapter = {
  list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
  state: vi.fn(async () => false),
  block: vi.fn(),
  unblock: vi.fn(),
};
const response = {
  access_token: 'test-access',
  token_type: 'Bearer',
  access_token_expires_at: new Date(Date.now() + 600_000).toISOString(),
  session_expires_at: '2099-01-08T00:00:00Z',
  identity: {
    user_id: 'test-user',
    session_id: 'test-session',
    is_staff: false,
  },
};

beforeEach(() => clearActiveSession());
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it.each(['login', 'register'] as const)(
  'finishes %s on the first submission when session activation precedes profile resolution',
  async (kind) => {
    vi.useFakeTimers();
    window.history.replaceState(
      null,
      '',
      kind === 'login' ? '/login' : '/register',
    );
    const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify(response), { status: 201 })
        : new Response(
            JSON.stringify({ items: [], next_cursor: null, lookback_days: 30 }),
            { status: 200 },
          ),
    );
    vi.stubGlobal('fetch', fetch);
    let resolveProfile!: () => void;
    const profile = new Promise<void>((resolve) => {
      resolveProfile = resolve;
    });
    const login = createGatewayLogin('https://gateway.example.test', 'cookie');
    const register = createGatewayRegistration(
      'https://gateway.example.test',
      'cookie',
    );
    render(
      <StrictMode>
        <UserBlocksProvider adapter={blocks}>
          <RegistrationEnergyProvider>
            <App
              rolesAdapter={testRolesAdapter}
              messagesAdapter={mockChannelMessagesAdapter}
              serversAdapter={mockServersAdapter}
              login={async (input) => {
                const user = await login(input);
                await profile;
                return user;
              }}
              register={async (input) => {
                const user = await register(input);
                await profile;
                return user;
              }}
              logout={vi.fn(async () => undefined)}
              refreshSession={vi.fn(async () => undefined)}
              recoveryAdapter={mockAuthAdapter}
            />
          </RegistrationEnergyProvider>
        </UserBlocksProvider>
      </StrictMode>,
    );
    if (kind === 'register') {
      fill('Nombre de usuario', 'New Person');
      fill('Confirmar contraseña', 'Password1');
    }
    fill('Correo electrónico', 'new@example.test');
    fill('Contraseña', 'Password1');
    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', {
          name: kind === 'login' ? 'Iniciar sesión' : 'Crear cuenta',
        }),
      ),
    );
    expect(getActiveSession()?.accessToken).toBe('test-access');
    expect(screen.getByLabelText('Correo electrónico')).toHaveValue(
      'new@example.test',
    );
    expect(
      screen.getByRole('button', {
        name: kind === 'login' ? 'Ingresando…' : 'Creando cuenta…',
      }),
    ).toBeDisabled();
    await act(async () => resolveProfile());
    if (kind === 'register') {
      expect(
        screen.getByRole('status', {
          name: 'Cuenta creada. Entrando a tu comunidad…',
        }),
      ).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(3400));
    }
    expect(
      screen.getByRole('heading', { name: 'Empezá a conversar' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/home');
    // The notification indicator now performs independent read-only history
    // requests after activation. Authentication must still submit exactly once.
    expect(
      fetch.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1);
  },
);
