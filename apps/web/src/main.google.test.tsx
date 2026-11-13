import type { ReactNode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { expandServerRail } from './test/serverManagement';

const composition = vi.hoisted(() => ({ render: vi.fn(), proof: vi.fn() }));
vi.mock('react-dom/client', () => ({
  createRoot: vi.fn(() => composition),
}));
vi.mock('./core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
  loadWebPushConfig: () => undefined,
}));
vi.mock('./core/webGoogleProof', () => ({
  createWebGoogleProof: () => composition.proof,
}));

const id = (suffix: string) =>
  `10000000-0000-4000-8000-${suffix.padStart(12, '0')}`;
const wireSession = () => ({
  access_token: 'test-only-access',
  token_type: 'Bearer',
  access_token_expires_at: new Date(Date.now() + 900_000).toISOString(),
  session_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  identity: { user_id: id('1'), session_id: id('2'), is_staff: false },
  user: { email: 'learner@gmail.com', display_name: 'Learner' },
});
const profile = {
  name: 'Authoritative learner',
  avatar: null,
  description: '',
  registered_at: '2026-10-20T00:00:00Z',
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

let shared: typeof import('@discordia/shared');
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let exchange: () => Promise<Response>;
let readProfile: () => Promise<Response>;
let readBlocks: (init?: RequestInit) => Promise<Response>;
let refresh: () => Promise<Response>;

// Importing the complete production graph can be slow on mounted worktrees.
// Observable interaction waits retain Testing Library's normal timeouts.
beforeEach(async () => {
  vi.resetModules();
  shared = await import('@discordia/shared');
  shared.clearActiveSession();
  sessionStorage.clear();
  localStorage.clear();
  composition.render.mockClear();
  composition.proof.mockReset().mockResolvedValue('test-only-google-proof');
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-only-client');
  window.history.replaceState(null, '', '/login');
  document.body.innerHTML = '<div id="root"></div>';
  exchange = async () => json(wireSession(), 201);
  readProfile = async () => json(profile);
  readBlocks = async () => json({ blocks: [], next_cursor: null });
  refresh = async () => json(wireSession());
  fetcher = vi.fn(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/federated/google/challenges'))
      return json({ challenge: 'a'.repeat(43), nonce: 'b'.repeat(64) }, 201);
    if (path.endsWith('/federated/google')) return exchange();
    if (path.endsWith('/me/profile')) return readProfile();
    if (path.endsWith('/me/blocks')) return readBlocks(init);
    if (path === '/api/v1/servers')
      return json({ servers: [], next_cursor: null });
    if (path === '/api/v1/users/sessions') return json(wireSession(), 201);
    if (path.endsWith('/sessions/refresh')) return refresh();
    if (path.endsWith('/sessions/current'))
      return new Response(null, { status: 204 });
    throw new Error(`Unexpected test request: ${path}`);
  });
  vi.stubGlobal('fetch', fetcher);
  // Keep real socket adapters; the external browser connection never becomes ready.
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      static OPEN = 1;
      readyState = 0;
      close() {
        this.readyState = 3;
      }
      send() {}
    },
  );
}, 60_000);

afterEach(() => {
  cleanup();
  shared.clearActiveSession();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function boot() {
  await import('./main');
  await waitFor(() => expect(composition.render).toHaveBeenCalledOnce());
  // Render the complete production tree, including StrictMode and session providers.
  await act(async () => {
    render(composition.render.mock.calls[0][0] as ReactNode);
  });
  await waitFor(() =>
    expect(screen.queryByText('Restaurando sesión…')).not.toBeInTheDocument(),
  );
}

/** Settle the controlled proof/exchange microtasks and their React updates before
 * observing the result. A synchronous click leaves this work racing findBy's
 * one-second deadline under CI load. Deliberately deferred responses remain pending.
 */
async function google() {
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Continuar con Google' }),
    );
  });
}

async function home() {
  expect(
    await screen.findByRole('heading', { name: 'Empezá a conversar' }),
  ).toBeInTheDocument();
  expect(window.location.pathname).toBe('/home');
}

function requests(path: string) {
  return fetcher.mock.calls.filter(
    ([url]) => new URL(String(url)).pathname === path,
  );
}

async function openProfile() {
  expandServerRail();
  fireEvent.click(screen.getByRole('button', { name: 'Editar perfil' }));
  await screen.findByRole('dialog', { name: 'Editar perfil' });
}

async function closeProfile() {
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
  await waitFor(() => expect(window.location.pathname).toBe('/home'));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: 'Editar perfil' }),
    ).not.toBeInTheDocument(),
  );
}

it('completes Google login through the production session and navigation boundary after profile enrichment', async () => {
  const enrichment = deferred<Response>();
  readProfile = () => enrichment.promise;
  await boot();
  const replace = vi.spyOn(window.history, 'replaceState');
  await google();
  await waitFor(() =>
    expect(requests('/api/v1/users/me/profile')).toHaveLength(1),
  );
  const signal = composition.proof.mock.calls[0][1] as AbortSignal;
  expect(signal.aborted).toBe(false);
  expect(shared.getActiveSession()).toBeDefined();
  expect(shared.getSessionState().user).toBeUndefined();
  expect(window.location.pathname).toBe('/login');
  readProfile = async () => json(profile);
  await act(async () => enrichment.resolve(json(profile)));
  await home();
  expect(shared.getSessionState().user?.displayName).toBe(profile.name);
  expect(replace).toHaveBeenCalledWith(null, '', '/home');
  expect(requests('/api/v1/users/sessions/federated/google')).toHaveLength(1);
}, 60_000);

it.each(['cancelled', 'unavailable'] as const)(
  'does not enter Home when the provider returns %s',
  async (code) => {
    composition.proof.mockRejectedValue(new shared.GoogleLoginError(code));
    await boot();
    await google();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Continuar con Google' }),
      ).toBeEnabled(),
    );
    expect(window.location.pathname).toBe('/login');
    expect(shared.getSessionState().user).toBeUndefined();
    expect(shared.getActiveSession()).toBeUndefined();
    expect(requests('/api/v1/users/sessions/federated/google')).toHaveLength(0);
  },
);

it('keeps a rejected exchange on login without retrying it', async () => {
  exchange = async () => json({ code: 'invalid_google_proof' }, 401);
  await boot();
  await google();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'No pudimos ingresar con Google',
  );
  expect(window.location.pathname).toBe('/login');
  expect(shared.getSessionState().user).toBeUndefined();
  expect(shared.getActiveSession()).toBeUndefined();
  expect(requests('/api/v1/users/sessions/federated/google')).toHaveLength(1);
});

it('waits for explicit first-link password confirmation before entering Home', async () => {
  exchange = async () => json({ code: 'federated_link_required' }, 409);
  await boot();
  await google();
  const confirm = await screen.findByRole('button', {
    name: 'Confirmar vínculo con mi contraseña',
  });
  expect(window.location.pathname).toBe('/login');
  expect(shared.getActiveSession()).toBeUndefined();
  expect(shared.getSessionState().user).toBeUndefined();
  fireEvent.change(screen.getByLabelText('Contraseña'), {
    target: { value: 'test-only-password' },
  });
  exchange = async () => json(wireSession(), 201);
  fireEvent.click(confirm);
  await home();
  expect(composition.proof).toHaveBeenCalledOnce();
  const exchanges = requests('/api/v1/users/sessions/federated/google');
  expect(exchanges).toHaveLength(2);
  expect(JSON.parse(exchanges[1][1]!.body as string).link_password).toBe(
    'test-only-password',
  );
  expect(requests('/api/v1/users/sessions')).toHaveLength(0);
});

it('ignores provider proof returned after leaving the login screen', async () => {
  const proof = deferred<string>();
  composition.proof.mockReturnValue(proof.promise);
  await boot();
  await google();
  await waitFor(() => expect(composition.proof).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
  expect((composition.proof.mock.calls[0][1] as AbortSignal).aborted).toBe(
    true,
  );
  await act(async () => proof.resolve('test-only-late-proof'));
  expect(window.location.pathname).toBe('/register');
  expect(shared.getSessionState().user).toBeUndefined();
  expect(requests('/api/v1/users/sessions/federated/google')).toHaveLength(0);
});

it('does not publish a late identity after leaving during profile enrichment', async () => {
  const enrichment = deferred<Response>();
  readProfile = () => enrichment.promise;
  await boot();
  await google();
  await waitFor(() =>
    expect(requests('/api/v1/users/me/profile')).toHaveLength(1),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Registrarse' }));
  expect((composition.proof.mock.calls[0][1] as AbortSignal).aborted).toBe(
    true,
  );
  await act(async () => enrichment.resolve(json(profile)));
  expect(window.location.pathname).toBe('/register');
  expect(shared.getSessionState().user).toBeUndefined();
});

it('preserves password login through session activation and profile enrichment', async () => {
  const enrichment = deferred<Response>();
  readProfile = () => enrichment.promise;
  await boot();
  fireEvent.change(screen.getByLabelText('Correo electrónico'), {
    target: { value: 'learner@gmail.com' },
  });
  fireEvent.change(screen.getByLabelText('Contraseña'), {
    target: { value: 'test-only-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
  await waitFor(() =>
    expect(requests('/api/v1/users/me/profile')).toHaveLength(1),
  );
  readProfile = async () => json(profile);
  await act(async () => enrichment.resolve(json(profile)));
  await home();
  expect(shared.getSessionState().user?.displayName).toBe(profile.name);
  expect(composition.proof).not.toHaveBeenCalled();
});

it('continues a pending invitation after Google login without automatically redeeming it', async () => {
  const token = 'i'.repeat(43);
  window.history.replaceState(null, '', `/invite#token=${token}`);
  await boot();
  expect(window.location.hash).toBe('');
  await google();
  expect(
    await screen.findByRole('heading', { name: 'Unirte a un servidor' }),
  ).toBeInTheDocument();
  expect(window.location.pathname).toBe('/invite');
  expect(shared.getSessionState().user?.displayName).toBe(profile.name);
  expect(requests('/api/v1/servers/invitations/redeem')).toHaveLength(0);
  expect(
    screen.getByRole('button', { name: 'Confirmar ingreso' }),
  ).toBeEnabled();
});

it('retains a pending block-list read across Home/Profile and cancels it on logout', async () => {
  const blocks = deferred<Response>();
  readBlocks = () => blocks.promise;
  await boot();
  await google();
  await home();
  await openProfile();
  await waitFor(() =>
    expect(requests('/api/v1/users/me/blocks')).toHaveLength(1),
  );
  const signal = requests('/api/v1/users/me/blocks')[0][1]!.signal!;
  await closeProfile();
  expect(signal.aborted).toBe(false);
  await openProfile();
  expect(requests('/api/v1/users/me/blocks')).toHaveLength(1);
  expect(signal.aborted).toBe(false);
  await closeProfile();
  expandServerRail();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(signal.aborted).toBe(true);
  await act(async () =>
    blocks.resolve(json({ blocks: [], next_cursor: null })),
  );
  expect(shared.getSessionState().user).toBeUndefined();
});

it('retires a pending block-list read when the logical session is replaced', async () => {
  const blocks = deferred<Response>();
  readBlocks = () => blocks.promise;
  await boot();
  await google();
  await home();
  await openProfile();
  await waitFor(() =>
    expect(requests('/api/v1/users/me/blocks')).toHaveLength(1),
  );
  const signal = requests('/api/v1/users/me/blocks')[0][1]!.signal!;
  const session = shared.getActiveSession()!;
  await act(async () =>
    shared.setActiveSession({ ...session, accessToken: 'test-only-renewed' }),
  );
  expect(signal.aborted).toBe(false);
  expect(requests('/api/v1/users/me/blocks')).toHaveLength(1);
  readBlocks = async () => json({ blocks: [], next_cursor: null });
  await act(async () =>
    shared.setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: id('3') },
    }),
  );
  expect(signal.aborted).toBe(true);
  await waitFor(() =>
    expect(requests('/api/v1/users/me/blocks')).toHaveLength(2),
  );
  await act(async () =>
    blocks.resolve(json({ blocks: [], next_cursor: null })),
  );
  expect(window.location.pathname).toBe('/profile');
});

it('restores a reload through production startup before mounting the protected workspace', async () => {
  localStorage.setItem(
    'discordia.session-user',
    JSON.stringify({ email: 'learner@gmail.com', displayName: 'Saved name' }),
  );
  window.history.replaceState(null, '', '/home');
  await boot();
  await home();
  expect(shared.getSessionState().user?.displayName).toBe(profile.name);
  expect(requests('/api/v1/users/sessions/refresh')).toHaveLength(1);
  expect(requests('/api/v1/users/sessions')).toHaveLength(0);
});

it('preserves the saved identity through an unavailable startup and retries without login', async () => {
  const user = { email: 'learner@gmail.com', displayName: 'Saved name' };
  localStorage.setItem('discordia.session-user', JSON.stringify(user));
  window.history.replaceState(null, '', '/home');
  refresh = async () => {
    throw new TypeError('offline');
  };
  await boot();
  expect(
    screen.getByRole('button', { name: 'Reintentar' }),
  ).toBeInTheDocument();
  expect(shared.getSessionState()).toEqual({});
  expect(JSON.parse(localStorage.getItem('discordia.session-user')!)).toEqual(
    user,
  );
  expect(requests('/api/v1/users/sessions/refresh')).toHaveLength(1);
  refresh = async () => json(wireSession());
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await home();
  expect(requests('/api/v1/users/sessions/refresh')).toHaveLength(2);
  expect(requests('/api/v1/users/sessions')).toHaveLength(0);
});
