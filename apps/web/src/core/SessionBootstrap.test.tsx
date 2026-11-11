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
  createGatewayRefresh,
  getActiveSession,
  setAuthenticatedUser,
  useAuthSession,
} from '@discordia/shared';

import { SessionBootstrap } from './SessionBootstrap';
import {
  readSessionUser,
  rememberSessionUser,
  restoreSessionUser,
} from './sessionUserStorage';

const user = { email: 'learner@example.com', displayName: 'Learner' };
const session = {
  access_token: 'test-access',
  token_type: 'Bearer',
  access_token_expires_at: '2099-01-01T00:15:00Z',
  session_expires_at: '2099-01-08T00:00:00Z',
  identity: {
    user_id: 'test-user',
    session_id: 'test-session',
    is_staff: false,
  },
};

beforeEach(() => {
  clearActiveSession();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearActiveSession();
});

function Routes() {
  return <p>{useAuthSession().user ? 'Protected workspace' : 'Login'}</p>;
}

function mount() {
  const refresh = createGatewayRefresh('https://gateway.example.test');
  async function restore() {
    const restored = await restoreSessionUser(refresh);
    if (restored) setAuthenticatedUser(restored);
    else clearActiveSession();
  }
  render(
    <StrictMode>
      <SessionBootstrap restore={restore}>
        <Routes />
      </SessionBootstrap>
    </StrictMode>,
  );
}

it('keeps routes closed during refresh and issues only one request under StrictMode', async () => {
  rememberSessionUser(user);
  let respond!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  await act(async () => undefined);
  expect(
    screen.getByRole('heading', { name: 'Restaurando sesión…' }),
  ).toBeInTheDocument();
  expect(screen.queryByText('Login')).not.toBeInTheDocument();
  expect(screen.queryByText('Protected workspace')).not.toBeInTheDocument();
  await act(async () =>
    respond(new Response(JSON.stringify(session), { status: 200 })),
  );
  expect(screen.getByText('Protected workspace')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    'https://gateway.example.test/api/v1/users/sessions/refresh',
    {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    },
  );
  expect(localStorage.getItem('discordia.session-user')).not.toContain(
    'test-access',
  );
});

it.each(['network', 'service', 'malformed'] as const)(
  'preserves the saved label after a %s failure and restores only after explicit retry',
  async (failure) => {
    rememberSessionUser(user);
    const fetch = vi.fn();
    if (failure === 'network')
      fetch.mockRejectedValueOnce(new TypeError('offline'));
    else
      fetch.mockResolvedValueOnce(
        new Response('{}', { status: failure === 'service' ? 503 : 200 }),
      );
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify(session), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetch);
    mount();
    expect(
      await screen.findByRole('button', { name: 'Reintentar' }),
    ).toBeInTheDocument();
    expect(readSessionUser()).toEqual(user);
    expect(getActiveSession()).toBeUndefined();
    expect(screen.queryByText('Login')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Protected workspace')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it('returns to login and forgets the label when Users rejects the saved credential', async () => {
  rememberSessionUser(user);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 401 })),
  );
  mount();
  expect(await screen.findByText('Login')).toBeInTheDocument();
  expect(readSessionUser()).toBeUndefined();
  expect(getActiveSession()).toBeUndefined();
});

it('opens login without a refresh when no saved session exists', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mount();
  expect(await screen.findByText('Login')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});
