import { describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';

const creationResponse = {
  server: {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'La Taberna',
    icon_url: null,
    owner_membership_id: '22222222-2222-4222-8222-222222222222',
    default_role_id: '33333333-3333-4333-8333-333333333333',
    created_at: '2026-09-18T18:00:00Z',
  },
  channels: [
    {
      id: '44444444-4444-4444-8444-444444444444',
      server_id: '11111111-1111-4111-8111-111111111111',
      name: 'general',
      kind: 'text',
      created_at: '2026-09-18T18:00:00Z',
    },
    {
      id: '55555555-5555-4555-8555-555555555555',
      server_id: '11111111-1111-4111-8111-111111111111',
      name: 'general',
      kind: 'voice',
      created_at: '2026-09-18T18:00:00Z',
    },
  ],
};

const detail = {
  id: creationResponse.server.id,
  name: 'La Taberna',
  channels: [
    { id: creationResponse.channels[0].id, name: 'general', kind: 'text' },
    { id: creationResponse.channels[1].id, name: 'general', kind: 'voice' },
  ],
};

const createdChannelResponse = {
  id: '66666666-6666-4666-8666-666666666666',
  server_id: creationResponse.server.id,
  category_id: null,
  name: 'noticias',
  kind: 'text',
  topic: 'Novedades del servidor',
  version: 1,
  created_at: '2026-09-18T19:00:00Z',
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function setup(response = jsonResponse(creationResponse, 201)) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  const getAuthorization = vi.fn<
    () => { accessToken: string; userId: string } | undefined
  >(() => ({
    accessToken: 'access-token',
    userId: 'user-1',
  }));
  const adapter = createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.example.test/',
    createRequestId: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    fetch,
    getAuthorization,
  });
  return { adapter, fetch, getAuthorization };
}

describe('Gateway Servers adapter', () => {
  it('creates a server through the Gateway', async () => {
    const { adapter, fetch } = setup();

    await expect(adapter.create('La Taberna')).resolves.toEqual(detail);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://gateway.example.test/api/v1/servers',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'La Taberna',
          icon_url: null,
          request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        }),
      },
    );
  });

  it('loads bounded member pages from Servers, including after a new adapter instance', async () => {
    const page = {
      servers: [creationResponse.server],
      next_cursor: '22222222-2222-4222-8222-222222222222',
    };
    const { adapter, fetch } = setup(jsonResponse(page));

    await expect(adapter.list()).resolves.toEqual({
      servers: [{ id: detail.id, name: detail.name }],
      nextCursor: page.next_cursor,
    });
    fetch.mockResolvedValueOnce(jsonResponse(page));
    await adapter.list(page.next_cursor);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'https://gateway.example.test/api/v1/servers?limit=50',
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
        },
      },
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `https://gateway.example.test/api/v1/servers?limit=50&cursor=${page.next_cursor}`,
      expect.anything(),
    );
  });

  it('accepts an idempotent creation response', async () => {
    const { adapter } = setup(jsonResponse(creationResponse, 200));
    await expect(adapter.create('La Taberna')).resolves.toEqual(detail);
  });

  it('opens a server through its protected navigation route', async () => {
    const navigationResponse = {
      server: creationResponse.server,
      channels: creationResponse.channels,
    };
    const { adapter, fetch } = setup(jsonResponse(navigationResponse));

    await expect(adapter.open(creationResponse.server.id)).resolves.toEqual(
      detail,
    );
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
        },
      },
    );
  });

  it('creates normalized channel metadata through the protected Gateway route', async () => {
    const { adapter, fetch } = setup(jsonResponse(createdChannelResponse, 201));

    await expect(
      adapter.createChannel(creationResponse.server.id, {
        name: ' Noticias ',
        kind: 'text',
        topic: ' Novedades del servidor ',
      }),
    ).resolves.toEqual({
      id: createdChannelResponse.id,
      name: 'noticias',
      kind: 'text',
      topic: 'Novedades del servidor',
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}/channels`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'noticias',
          kind: 'text',
          topic: 'Novedades del servidor',
          category_id: null,
        }),
      },
    );
  });

  it.each([
    [401, 'La sesión terminó. Volvé a iniciar sesión.'],
    [403, 'No tenés permiso para crear canales acá.'],
    [404, 'Este servidor no está disponible.'],
    [409, 'Ya existe un canal con ese nombre.'],
    [422, 'Revisá los datos del canal e intentá nuevamente.'],
    [500, 'No pudimos crear el canal. Intentá nuevamente.'],
  ])(
    'maps channel creation status %i to a safe message',
    async (status, message) => {
      const { adapter } = setup(jsonResponse({}, status));
      await expect(
        adapter.createChannel(detail.id, { name: 'noticias', kind: 'text' }),
      ).rejects.toThrow(message);
    },
  );

  it.each([
    [401, 'La sesión terminó. Volvé a iniciar sesión.'],
    [403, 'No tenés permiso para acceder a este servidor.'],
    [404, 'Este servidor no está disponible.'],
    [422, 'Revisá los datos del servidor e intentá nuevamente.'],
    [500, 'No pudimos completar la operación. Intentá nuevamente.'],
  ])('maps status %i to a safe message', async (status, message) => {
    const { adapter } = setup(jsonResponse({}, status));
    await expect(adapter.open(detail.id)).rejects.toThrow(message);
  });

  it('maps network and malformed responses without exposing internals', async () => {
    const offline = setup();
    offline.fetch.mockRejectedValueOnce(
      new TypeError('private network details'),
    );
    await expect(offline.adapter.open(detail.id)).rejects.toThrow(
      'No pudimos comunicarnos con el servidor.',
    );

    const malformed = setup(jsonResponse({ server: {}, channels: [] }));
    await expect(malformed.adapter.open(detail.id)).rejects.toThrow(
      'El servidor devolvió una respuesta inesperada.',
    );
  });

  it('requires an active session for each list read', async () => {
    const { adapter, getAuthorization } = setup();
    getAuthorization.mockReturnValue(undefined);
    await expect(adapter.list()).rejects.toThrow(
      'La sesión terminó. Volvé a iniciar sesión.',
    );
  });
});
