import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewayProfileReader,
  createGatewayProfileUpdater,
  GatewayProfileError,
} from './gatewayProfile';

const user = { email: 'alex@example.test', displayName: 'Alex' };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  clearActiveSession();
  setActiveSession({
    accessToken: 'access-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-09-17T23:00:00Z',
    sessionExpiresAt: '2026-09-24T23:00:00Z',
    identity: {
      userId: 'user-id',
      sessionId: 'session-id',
      isStaff: false,
    },
  });
});

afterEach(() => {
  clearActiveSession();
});

describe('Gateway own-profile reader', () => {
  it('uses the active bearer through the Gateway and maps the Users contract', async () => {
    const fetchImplementation = vi.fn().mockResolvedValue(
      response({
        name: 'Alex Discordia',
        avatar: 'https://cdn.example.test/alex.png',
        description: 'Una comunidad para compartir.',
        registered_at: '2026-09-01T12:00:00Z',
      }),
    );
    const readProfile = createGatewayProfileReader(
      'https://gateway.example.test/',
      { fetch: fetchImplementation },
    );

    await expect(readProfile(user)).resolves.toEqual({
      displayName: 'Alex Discordia',
      avatarUrl: 'https://cdn.example.test/alex.png',
      description: 'Una comunidad para compartir.',
      registeredAt: '2026-09-01T12:00:00Z',
    });
    expect(fetchImplementation).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/me/profile',
      {
        method: 'GET',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
        },
      },
    );
  });

  it('does not call the Gateway without an active session', async () => {
    clearActiveSession();
    const fetchImplementation = vi.fn();
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: fetchImplementation,
    });

    await expect(readProfile(user)).rejects.toMatchObject({
      code: 'missing_session',
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it.each([
    ['an unauthorized response', response({}, 401), 'unauthorized'],
    ['a backend failure', response({}, 500), 'unexpected_response'],
    [
      'a malformed success response',
      response({ name: 'Alex' }),
      'unexpected_response',
    ],
  ])('rejects %s safely', async (_name, gatewayResponse, code) => {
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: vi.fn().mockResolvedValue(gatewayResponse),
    });

    await expect(readProfile(user)).rejects.toMatchObject({ code });
  });

  it('normalizes network failures', async () => {
    const readProfile = createGatewayProfileReader('https://gateway.test', {
      fetch: vi.fn().mockRejectedValue(new Error('private network detail')),
    });

    await expect(readProfile(user)).rejects.toEqual(
      new GatewayProfileError(
        'network_error',
        'No pudimos comunicarnos con el servidor.',
      ),
    );
  });
});

describe('Gateway own-profile updater', () => {
  it('sends only supplied fields as authenticated multipart data', async () => {
    const fetchImplementation = vi.fn().mockResolvedValue(
      response({
        name: 'Alex Updated',
        avatar: 'https://cdn.example.test/new.png',
        description: 'Nueva descripción',
        registered_at: '2026-09-01T12:00:00Z',
      }),
    );
    const updateProfile = createGatewayProfileUpdater(
      'https://gateway.example.test/',
      { fetch: fetchImplementation },
    );
    const avatar = new Blob(['image'], { type: 'image/png' });

    await expect(
      updateProfile({
        displayName: 'Alex Updated',
        avatar: { data: avatar, fileName: 'avatar.png' },
      }),
    ).resolves.toMatchObject({
      displayName: 'Alex Updated',
      avatarUrl: 'https://cdn.example.test/new.png',
    });

    const [url, request] = fetchImplementation.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://gateway.example.test/api/v1/users/me/profile');
    expect(request.method).toBe('PATCH');
    expect(request.headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer access-token',
    });
    const body = request.body as FormData;
    expect(body.get('name')).toBe('Alex Updated');
    expect(body.has('description')).toBe(false);
    expect(body.get('avatar')).toMatchObject({
      name: 'avatar.png',
      type: 'image/png',
    });
  });

  it('delegates avatar serialization to a platform adapter', async () => {
    const fetchImplementation = vi.fn().mockResolvedValue(
      response({
        name: 'Alex',
        avatar: null,
        description: '',
        registered_at: '2026-09-01T12:00:00Z',
      }),
    );
    const appendAvatar = vi.fn((form: FormData) => {
      form.append('avatar', 'native-file');
    });
    const updateProfile = createGatewayProfileUpdater('https://gateway.test', {
      fetch: fetchImplementation,
      appendAvatar,
    });
    const avatar = {
      uri: 'file:///avatar.png',
      mimeType: 'image/png',
      fileName: 'avatar.png',
    } as const;

    await expect(updateProfile({ avatar })).resolves.toMatchObject({
      displayName: 'Alex',
    });

    expect(appendAvatar).toHaveBeenCalledWith(expect.any(FormData), avatar);
  });

  it.each([
    ['invalid profile data', response({}, 422), 'invalid_profile'],
    ['an unavailable avatar provider', response({}, 502), 'avatar_unavailable'],
    ['an unauthorized response', response({}, 401), 'unauthorized'],
    ['an unexpected response', response({}, 500), 'unexpected_response'],
    [
      'a malformed success response',
      response({ name: 'Alex' }),
      'unexpected_response',
    ],
  ])('normalizes %s', async (_name, gatewayResponse, code) => {
    const updateProfile = createGatewayProfileUpdater('https://gateway.test', {
      fetch: vi.fn().mockResolvedValue(gatewayResponse),
    });

    await expect(updateProfile({ description: 'Bio' })).rejects.toMatchObject({
      code,
    });
  });

  it('does not call the Gateway without an active session', async () => {
    clearActiveSession();
    const fetchImplementation = vi.fn();
    const updateProfile = createGatewayProfileUpdater('https://gateway.test', {
      fetch: fetchImplementation,
    });

    await expect(updateProfile({ description: 'Bio' })).rejects.toMatchObject({
      code: 'missing_session',
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });
});

it('sends explicit empty status and reads the authoritative response', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    response({
      name: 'Alex',
      avatar: null,
      description: 'Bio',
      registered_at: '2026-09-01',
      custom_status: '',
    }),
  );
  const updated = await createGatewayProfileUpdater('https://gateway.test', {
    fetch: fetcher,
  })({ customStatus: '' });
  expect(updated.customStatus).toBe('');
  const form = fetcher.mock.calls[0][1].body as FormData;
  expect(form.get('custom_status')).toBe('');
  expect(form.has('description')).toBe(false);
});

it.each([null, 12, '😀'.repeat(65), 'bad\0text'])(
  'rejects malformed status %s',
  async (status) => {
    const fetcher = vi.fn().mockResolvedValue(
      response({
        name: 'Alex',
        avatar: null,
        description: '',
        registered_at: '2026-09-01',
        custom_status: status,
      }),
    );
    await expect(
      createGatewayProfileReader('https://gateway.test', { fetch: fetcher })(
        user,
      ),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  },
);
