import { afterEach, expect, it, vi } from 'vitest';

import { clearActiveSession, getSessionState } from './activeSession';
import {
  createPersistentGatewaySession,
  type PersistentSessionRecord,
} from './persistentGatewaySession';

const user = { email: 'learner@example.com', displayName: 'Learner' };
const response = {
  access_token: 'test-access',
  refresh_token: 'rotated-refresh',
  token_type: 'Bearer',
  access_token_expires_at: '2099-01-01T00:15:00Z',
  session_expires_at: '2099-01-08T00:00:00Z',
  identity: {
    user_id: 'test-user',
    session_id: 'test-session',
    is_staff: false,
  },
};

afterEach(() => clearActiveSession());

function createStore() {
  let value: PersistentSessionRecord | undefined = {
    user,
    refreshToken: 'stored-refresh',
  };
  return {
    read: vi.fn(async () => value),
    write: vi.fn(async (next: PersistentSessionRecord) => {
      value = next;
    }),
    clear: vi.fn(async () => {
      value = undefined;
    }),
  };
}

it.each(['network', 'service', 'malformed'] as const)(
  'keeps the native refresh token after a %s failure and validates it on a later attempt',
  async (failure) => {
    const persistence = createStore();
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (failure === 'network')
      fetch.mockRejectedValueOnce(new TypeError('offline'));
    else
      fetch.mockResolvedValueOnce(
        new Response('{}', { status: failure === 'service' ? 503 : 200 }),
      );
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify(response), { status: 200 }),
    );
    const owner = createPersistentGatewaySession({
      apiBaseUrl: 'https://gateway.example.test',
      persistence,
      fetch,
    });

    await expect(owner.restore()).rejects.toThrow();
    expect(getSessionState()).toEqual({});
    expect(persistence.clear).not.toHaveBeenCalled();
    expect(await persistence.read()).toEqual({
      user,
      refreshToken: 'stored-refresh',
    });
    expect(fetch).toHaveBeenCalledOnce();

    await expect(owner.restore()).resolves.toEqual(user);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://gateway.example.test/api/v1/users/sessions/refresh',
      expect.objectContaining({
        body: JSON.stringify({ refresh_token: 'stored-refresh' }),
      }),
    );
    expect(await persistence.read()).toEqual({
      user,
      refreshToken: 'rotated-refresh',
    });
    expect(getSessionState().user).toEqual(user);
  },
);

it('requires login if a lost rotation response leaves a rejected token on retry', async () => {
  const persistence = createStore();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValueOnce(new TypeError('response lost'))
    .mockResolvedValueOnce(new Response('{}', { status: 401 }));
  const owner = createPersistentGatewaySession({
    apiBaseUrl: 'https://gateway.example.test',
    persistence,
    fetch,
  });
  await expect(owner.restore()).rejects.toThrow();
  await expect(owner.restore()).resolves.toBeUndefined();
  expect(persistence.clear).toHaveBeenCalledOnce();
  expect(getSessionState()).toEqual({});
});
