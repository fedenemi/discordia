import { describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { ServerError } from './servers';

const navigationFixture = {
  order_version: '7',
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
      topic: 'Charlas generales',
      category_id: null,
      position: 0,
      version: 1,
      created_at: '2026-09-18T18:00:00Z',
    },
    {
      id: '55555555-5555-4555-8555-555555555555',
      server_id: '11111111-1111-4111-8111-111111111111',
      name: 'general-voice',
      kind: 'voice',
      category_id: null,
      position: 1,
      version: 1,
      created_at: '2026-09-18T18:00:00Z',
    },
  ],
};

// Exact creation representation: bootstrap responses do not include navigation metadata.
const creationResponse = {
  server: navigationFixture.server,
  channels: navigationFixture.channels.map(
    ({ id, server_id, name, kind, created_at }) => ({
      id,
      server_id,
      name,
      kind,
      created_at,
    }),
  ),
};
const createdSummary = {
  id: creationResponse.server.id,
  name: creationResponse.server.name,
  ownerMembershipId: creationResponse.server.owner_membership_id,
};

const detail = {
  canManageServerSettings: false,
  canViewMetrics: false,
  canManageMessages: false,
  canManageForbiddenWords: false,
  canBanMembers: false,
  id: creationResponse.server.id,
  name: 'La Taberna',
  ownerMembershipId: creationResponse.server.owner_membership_id,
  orderVersion: '7',
  categories: [],
  channels: [
    {
      id: navigationFixture.channels[0].id,
      name: 'general',
      kind: 'text',
      topic: 'Charlas generales',
      position: 0,
      version: 1,
    },
    {
      id: navigationFixture.channels[1].id,
      name: 'general-voice',
      kind: 'voice',
      position: 1,
      version: 1,
    },
  ],
};

const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const createInput = { name: 'La Taberna', requestId };

describe('Optional server icon transport (DIS-265)', () => {
  const iconUrl =
    'https://res.cloudinary.com/test-cloud/image/upload/server-icons/icon.png';
  const withIcon = {
    ...creationResponse,
    server: { ...creationResponse.server, icon_url: iconUrl },
  };

  it('uses multipart, the caller request ID and bearer without fixing the boundary', async () => {
    const { adapter, fetch } = setup(jsonResponse(withIcon, 201));
    const data = new Blob(['fixture'], { type: 'image/png' });
    await expect(
      adapter.create({
        ...createInput,
        icon: {
          kind: 'web',
          data,
          fileName: 'icon.png',
          mimeType: data.type,
          size: data.size,
        },
      }),
    ).resolves.toMatchObject({ iconUrl });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://gateway.example.test/api/v1/servers');
    expect(options?.method).toBe('POST');
    const headers = new Headers(options?.headers);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.has('Content-Type')).toBe(false);
    expect(headers.has('X-Discordia-User-Id')).toBe(false);
    const body = options?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('name')).toBe(createInput.name);
    expect(body.get('request_id')).toBe(requestId);
    expect(body.has('icon_url')).toBe(false);
    const file = body.get('icon') as File;
    expect(file.name).toBe('icon.png');
    expect(file.type).toBe('image/png');
    expect(await file.text()).toBe('fixture');
  });

  it('preserves the returned icon in create, a fresh member list and detail', async () => {
    const first = setup(jsonResponse(withIcon, 201));
    expect((await first.adapter.create(createInput)).iconUrl).toBe(iconUrl);
    const fresh = setup(
      jsonResponse({ servers: [withIcon.server], next_cursor: null }),
    );
    expect((await fresh.adapter.list()).servers[0].iconUrl).toBe(iconUrl);
    fresh.fetch.mockResolvedValueOnce(
      jsonResponse({
        ...navigationFixture,
        server: withIcon.server,
        categories: [],
        can_delete_channels: true,
      }),
    );
    expect((await fresh.adapter.open(detail.id)).iconUrl).toBe(iconUrl);
  });

  it.each([422, 502, 503])(
    'hides private provider errors for HTTP %s',
    async (status) => {
      const { adapter } = setup(
        jsonResponse({ detail: 'private-provider-secret' }, status),
      );
      let failure: unknown;
      try {
        await adapter.create(createInput);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(ServerError);
      if (!(failure instanceof ServerError)) {
        throw new Error('Expected a safe server error');
      }
      expect(failure.message.trim().length).toBeGreaterThan(0);
      expect(failure.message).not.toContain('private-provider-secret');
    },
  );

  it.each([502, 503])(
    'keeps a generic Gateway HTTP %s outcome uncertain',
    async (status) => {
      const { adapter } = setup(
        jsonResponse(
          {
            message: 'private-upstream-detail: invalid or interrupted response',
          },
          status,
        ),
      );
      const failure = await adapter.create(createInput).catch((error) => error);
      expect(failure).toBeInstanceOf(ServerError);
      expect(failure.outcomeUncertain).toBe(true);
      expect(failure.message.trim().length).toBeGreaterThan(0);
      expect(failure.message).not.toContain('private-upstream-detail');
    },
  );

  it.each([502, 503])(
    'keeps an unreadable Gateway HTTP %s outcome uncertain',
    async (status) => {
      const { adapter } = setup(
        new Response('<html>private-upstream-detail</html>', {
          status,
          headers: { 'Content-Type': 'text/html' },
        }),
      );
      const failure = await adapter.create(createInput).catch((error) => error);
      expect(failure).toBeInstanceOf(ServerError);
      expect(failure.outcomeUncertain).toBe(true);
      expect(failure.message).not.toContain('private-upstream-detail');
    },
  );

  it.each([
    [502, 'Server icon upload failed'],
    [503, 'Server icon uploads are unavailable'],
  ] as const)(
    'recognizes the Servers no-creation rejection for HTTP %s',
    async (status, detail) => {
      const { adapter } = setup(jsonResponse({ detail }, status));
      await expect(adapter.create(createInput)).rejects.toMatchObject({
        name: 'ServerError',
        outcomeUncertain: false,
      });
    },
  );

  it('reuses the supplied ID after a lost response instead of creating another UUID', async () => {
    const { adapter, fetch } = setup();
    fetch.mockRejectedValueOnce(new TypeError('private network failure'));
    await expect(adapter.create(createInput)).rejects.toThrow();
    await adapter.create(createInput);
    const bodies = fetch.mock.calls.map(([, options]) =>
      JSON.parse(options?.body as string),
    );
    expect(bodies.map((body) => body.request_id)).toEqual([
      requestId,
      requestId,
    ]);
    expect(bodies[1]).toEqual(bodies[0]);
  });
});

const categories = [
  {
    id: '77777777-7777-4777-8777-777777777777',
    server_id: creationResponse.server.id,
    name: 'Equipo',
    position: 0,
  },
  {
    id: '88888888-8888-4888-8888-888888888888',
    server_id: creationResponse.server.id,
    name: 'Proyectos',
    position: 1,
  },
];

const createdChannelResponse = {
  id: '66666666-6666-4666-8666-666666666666',
  server_id: creationResponse.server.id,
  category_id: null,
  name: 'noticias',
  kind: 'text',
  topic: 'Novedades del servidor',
  position: 0,
  version: 1,
  created_at: '2026-09-18T19:00:00Z',
};

const createdCategoryResponse = {
  ...categories[0],
  order_version: '8',
  created_at: '2026-09-18T19:30:00Z',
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
    fetch,
    getAuthorization,
  });
  return { adapter, fetch, getAuthorization };
}

describe('Gateway Servers adapter', () => {
  it.each([200, 201])(
    'accepts the actual creation acknowledgement for HTTP %s',
    async (status) => {
      const { adapter, fetch } = setup(jsonResponse(creationResponse, status));
      await expect(adapter.create(createInput)).resolves.toEqual(
        createdSummary,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][1]?.method).toBe('POST');
    },
  );

  it.each(['image/png', 'image/jpeg', 'image/webp'])(
    'accepts %s multipart creation without navigation fields',
    async (mimeType) => {
      const iconUrl = 'https://images.example.test/server-icon';
      const { adapter, fetch } = setup(
        jsonResponse(
          {
            ...creationResponse,
            server: { ...creationResponse.server, icon_url: iconUrl },
          },
          201,
        ),
      );
      const data = new Blob(['fixture'], { type: mimeType });
      await expect(
        adapter.create({
          ...createInput,
          icon: {
            kind: 'web',
            data,
            fileName: 'icon',
            mimeType,
            size: data.size,
          },
        }),
      ).resolves.toEqual({ ...createdSummary, iconUrl });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((fetch.mock.calls[0][1]!.body as FormData).get('request_id')).toBe(
        requestId,
      );
    },
  );

  it.each([
    null,
    {},
    { server: {} },
    { server: { id: '', name: 'Community' } },
    {
      server: { ...creationResponse.server, icon_url: 7 },
    },
  ])(
    'retains uncertain creation recovery for malformed acknowledgement %j',
    async (body) => {
      const { adapter, fetch } = setup(jsonResponse(body, 201));
      await expect(adapter.create(createInput)).rejects.toMatchObject({
        outcomeUncertain: true,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { category_id: undefined },
    { category_id: 7 },
    { position: undefined },
    { position: -1 },
    { position: 0.5 },
    { version: undefined },
    { version: 0 },
    { version: 1.5 },
    { version: '1' },
  ])('keeps navigation metadata strict for %j', async (invalid) => {
    const { adapter } = setup(
      jsonResponse({
        ...navigationFixture,
        categories: [],
        channels: [{ ...navigationFixture.channels[0], ...invalid }],
      }),
    );
    await expect(adapter.open(detail.id)).rejects.toBeInstanceOf(ServerError);
  });

  it.each([undefined, '', '0', '-1', '1.5', 7])(
    'keeps the navigation order revision strict for %j',
    async (orderVersion) => {
      const { adapter } = setup(
        jsonResponse({
          ...navigationFixture,
          order_version: orderVersion,
          categories: [],
        }),
      );
      await expect(adapter.open(detail.id)).rejects.toBeInstanceOf(ServerError);
    },
  );

  it('creates a server through the Gateway', async () => {
    const { adapter, fetch } = setup();

    await expect(adapter.create(createInput)).resolves.toEqual(createdSummary);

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
      servers: [
        {
          id: detail.id,
          name: detail.name,
          ownerMembershipId: detail.ownerMembershipId,
        },
      ],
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
    await expect(adapter.create(createInput)).resolves.toEqual(createdSummary);
  });

  it('opens a server through its protected navigation route', async () => {
    const navigationResponse = {
      order_version: navigationFixture.order_version,
      server: creationResponse.server,
      categories,
      channels: [
        { ...navigationFixture.channels[1], position: 0 },
        {
          ...navigationFixture.channels[0],
          category_id: categories[1].id,
          version: 4,
        },
      ],
      can_delete_channels: true,
    };
    const { adapter, fetch } = setup(jsonResponse(navigationResponse));

    await expect(adapter.open(creationResponse.server.id)).resolves.toEqual({
      ...detail,
      categories: categories.map(({ id, name, position }) => ({
        id,
        name,
        position,
      })),
      channels: [
        { ...detail.channels[1], position: 0 },
        {
          ...detail.channels[0],
          categoryId: categories[1].id,
          version: 4,
        },
      ],
      canDeleteChannels: true,
    });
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
      position: 0,
      version: 1,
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

  it('sends one versioned channel update and returns the refreshed channel', async () => {
    const channelId = navigationFixture.channels[0].id;
    const updatedResponse = {
      ...createdChannelResponse,
      id: channelId,
      name: 'anuncios',
      topic: 'Solo anuncios',
      position: 0,
      version: 2,
    };
    const { adapter, fetch } = setup(jsonResponse(updatedResponse));
    await expect(
      adapter.updateChannel(creationResponse.server.id, channelId, {
        name: ' Anuncios ',
        topic: ' Solo anuncios ',
        version: 1,
      }),
    ).resolves.toEqual({
      id: channelId,
      name: 'anuncios',
      kind: 'text',
      topic: 'Solo anuncios',
      position: 0,
      version: 2,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}/channels/${channelId}`,
      {
        method: 'PATCH',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          version: 1,
          name: 'anuncios',
          topic: 'Solo anuncios',
        }),
      },
    );
  });

  it('creates a category through Gateway while preserving capitalization', async () => {
    const { adapter, fetch } = setup(
      jsonResponse(createdCategoryResponse, 201),
    );

    await expect(
      adapter.createCategory(creationResponse.server.id, ' Equipo '),
    ).resolves.toEqual({ id: categories[0].id, name: 'Equipo', position: 0 });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}/categories`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: 'Equipo' }),
      },
    );
  });

  it('moves a channel with its observed version and uses null for General', async () => {
    const categorized = {
      ...createdChannelResponse,
      category_id: categories[0].id,
      version: 2,
    };
    const inGeneral = {
      ...categorized,
      category_id: null,
      version: 3,
    };
    const { adapter, fetch } = setup(jsonResponse(categorized));
    fetch.mockResolvedValueOnce(jsonResponse(categorized));
    fetch.mockResolvedValueOnce(jsonResponse(inGeneral));

    await expect(
      adapter.moveChannel(
        creationResponse.server.id,
        createdChannelResponse.id,
        categories[0].id,
        1,
      ),
    ).resolves.toMatchObject({
      categoryId: categories[0].id,
      version: 2,
    });
    await expect(
      adapter.moveChannel(
        creationResponse.server.id,
        createdChannelResponse.id,
        null,
        2,
      ),
    ).resolves.toMatchObject({ version: 3 });

    expect(fetch).toHaveBeenNthCalledWith(
      1,
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}/channels/${createdChannelResponse.id}`,
      {
        method: 'PATCH',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          category_id: categories[0].id,
          version: 1,
        }),
      },
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `https://gateway.example.test/api/v1/servers/${creationResponse.server.id}/channels/${createdChannelResponse.id}`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ category_id: null, version: 2 }),
      }),
    );
  });

  it('reorders categories and channels with the exact observed revision contract', async () => {
    const categoryResult = {
      resource_type: 'category',
      resource_id: categories[1].id,
      category_id: null,
      position: 0,
      order_version: '8',
    };
    const channelResult = {
      resource_type: 'channel',
      resource_id: navigationFixture.channels[0].id,
      category_id: categories[0].id,
      position: 1,
      order_version: '9',
    };
    const { adapter, fetch } = setup(jsonResponse(categoryResult));
    fetch.mockResolvedValueOnce(jsonResponse(categoryResult));
    fetch.mockResolvedValueOnce(jsonResponse(channelResult));

    await expect(
      adapter.reorderNavigation(detail.id, {
        resourceType: 'category',
        resourceId: categories[1].id,
        position: 0,
        orderVersion: '7',
      }),
    ).resolves.toEqual({
      resourceType: 'category',
      resourceId: categories[1].id,
      categoryId: null,
      position: 0,
      orderVersion: '8',
    });
    await expect(
      adapter.reorderNavigation(detail.id, {
        resourceType: 'channel',
        resourceId: navigationFixture.channels[0].id,
        categoryId: categories[0].id,
        position: 1,
        orderVersion: '8',
      }),
    ).resolves.toEqual({
      resourceType: 'channel',
      resourceId: navigationFixture.channels[0].id,
      categoryId: categories[0].id,
      position: 1,
      orderVersion: '9',
    });

    expect(fetch).toHaveBeenNthCalledWith(
      1,
      `https://gateway.example.test/api/v1/servers/${detail.id}/navigation-order`,
      {
        method: 'PATCH',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          resource_type: 'category',
          resource_id: categories[1].id,
          position: 0,
          order_version: '7',
        }),
      },
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `https://gateway.example.test/api/v1/servers/${detail.id}/navigation-order`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          resource_type: 'channel',
          resource_id: navigationFixture.channels[0].id,
          category_id: categories[0].id,
          position: 1,
          order_version: '8',
        }),
      }),
    );
  });

  it.each([
    [401, 'sesión'],
    [403, 'permiso'],
    [404, 'disponible'],
    [409, 'otro dispositivo'],
    [422, 'posición'],
    [500, 'confirmar'],
  ])(
    'maps navigation ordering status %i to a safe message',
    async (status, message) => {
      const { adapter } = setup(jsonResponse({}, status));
      await expect(
        adapter.reorderNavigation(detail.id, {
          resourceType: 'channel',
          resourceId: navigationFixture.channels[0].id,
          categoryId: null,
          position: 0,
          orderVersion: '7',
        }),
      ).rejects.toThrow(message);
    },
  );

  it('does not retry uncertain ordering and rejects a mismatched acknowledgment', async () => {
    const offline = setup();
    offline.fetch.mockRejectedValueOnce(
      new TypeError('private network detail'),
    );
    const uncertain = await offline.adapter
      .reorderNavigation(detail.id, {
        resourceType: 'category',
        resourceId: categories[0].id,
        position: 1,
        orderVersion: '7',
      })
      .catch((error) => error);
    expect(uncertain).toBeInstanceOf(ServerError);
    expect(uncertain.outcomeUncertain).toBe(true);
    expect(offline.fetch).toHaveBeenCalledTimes(1);

    const mismatched = setup(
      jsonResponse({
        resource_type: 'category',
        resource_id: categories[1].id,
        category_id: null,
        position: 0,
        order_version: '8',
      }),
    );
    await expect(
      mismatched.adapter.reorderNavigation(detail.id, {
        resourceType: 'category',
        resourceId: categories[0].id,
        position: 0,
        orderVersion: '7',
      }),
    ).rejects.toMatchObject({ outcomeUncertain: true });
    expect(mismatched.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'La sesión terminó. Volvé a iniciar sesión.'],
    [403, 'No tenés permiso para editar canales acá.'],
    [404, 'El canal ya no está disponible.'],
    [
      409,
      'El canal fue modificado por otra persona. Actualizá y volvé a intentar.',
    ],
    [422, 'Revisá los datos del canal e intentá nuevamente.'],
    [500, 'No pudimos guardar los cambios. Intentá nuevamente.'],
  ])(
    'maps channel update status %i to a safe message',
    async (status, message) => {
      const { adapter } = setup(jsonResponse({}, status));
      await expect(
        adapter.updateChannel(detail.id, 'channel-1', {
          name: 'noticias',
          version: 1,
        }),
      ).rejects.toThrow(message);
    },
  );

  it.each([
    [401, 'sesión'],
    [403, 'permiso'],
    [404, 'servidor'],
    [409, 'categoría'],
    [422, 'nombre'],
  ])(
    'maps category creation status %i to a safe message',
    async (status, message) => {
      const { adapter } = setup(jsonResponse({}, status));
      await expect(adapter.createCategory(detail.id, 'Equipo')).rejects.toThrow(
        message,
      );
    },
  );

  it.each([
    [401, 'sesión'],
    [403, 'permiso'],
    [404, 'disponible'],
    [409, 'Actualizá'],
    [422, 'datos'],
  ])(
    'maps channel movement status %i to a safe message',
    async (status, message) => {
      const { adapter } = setup(jsonResponse({}, status));
      await expect(
        adapter.moveChannel(detail.id, createdChannelResponse.id, null, 1),
      ).rejects.toThrow(message);
    },
  );

  it('does not retry an uncertain movement and rejects malformed mutation responses', async () => {
    const offline = setup();
    offline.fetch.mockRejectedValueOnce(
      new TypeError('private network details'),
    );
    await expect(
      offline.adapter.moveChannel(
        detail.id,
        createdChannelResponse.id,
        categories[0].id,
        1,
      ),
    ).rejects.toThrow('comunicarnos');
    expect(offline.fetch).toHaveBeenCalledTimes(1);

    const malformedCategory = setup(
      jsonResponse({ id: categories[0].id }, 201),
    );
    await expect(
      malformedCategory.adapter.createCategory(detail.id, 'Equipo'),
    ).rejects.toThrow('respuesta inesperada');
    const malformedMove = setup(
      jsonResponse({ ...createdChannelResponse, version: 'two' }),
    );
    await expect(
      malformedMove.adapter.moveChannel(
        detail.id,
        createdChannelResponse.id,
        null,
        1,
      ),
    ).rejects.toThrow('respuesta inesperada');
  });

  it('sends one confirmed deletion and checks the acknowledged channel', async () => {
    const channelId = navigationFixture.channels[0].id;
    const { adapter, fetch } = setup(
      jsonResponse({
        channel_id: channelId,
        server_id: detail.id,
        requested_at: '2026-09-24T12:00:00Z',
      }),
    );
    await adapter.deleteChannel(detail.id, channelId, 'general');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://gateway.example.test/api/v1/servers/${detail.id}/channels/${channelId}`,
      {
        method: 'DELETE',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirm_channel_name: 'general' }),
      },
    );
  });

  it.each([
    [403, 'Ya no tenés permiso'],
    [404, 'ya no está disponible'],
    [409, 'nombre del canal cambió'],
    [422, 'Revisá el nombre'],
  ])('maps deletion status %i to a safe message', async (status, message) => {
    const { adapter } = setup(jsonResponse({}, status));
    await expect(
      adapter.deleteChannel(detail.id, 'channel-1', 'general'),
    ).rejects.toThrow(message);
  });

  it('rejects a deletion response for another channel', async () => {
    const { adapter } = setup(
      jsonResponse({
        channel_id: 'other',
        server_id: detail.id,
        requested_at: '2026-09-24T12:00:00Z',
      }),
    );
    await expect(
      adapter.deleteChannel(detail.id, 'channel-1', 'general'),
    ).rejects.toThrow('respuesta inesperada');
  });

  it('bounds an uncertain deletion without repeating the command', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, fetch } = setup();
      fetch.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          }),
      );
      const request = adapter.deleteChannel(detail.id, 'channel-1', 'general');
      const result = expect(request).rejects.toThrow('tardó demasiado');
      await vi.advanceTimersByTimeAsync(15_000);
      await result;
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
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

    const incompleteNavigation = setup(
      jsonResponse({
        server: creationResponse.server,
        categories: [],
        channels: [
          {
            ...navigationFixture.channels[0],
            version: undefined,
          },
        ],
      }),
    );
    await expect(incompleteNavigation.adapter.open(detail.id)).rejects.toThrow(
      'El servidor devolvió una respuesta inesperada.',
    );
  });

  it.each([undefined, null, 'not-a-uuid'])(
    'rejects navigation without a valid owner membership: %s',
    async (owner_membership_id) => {
      const { adapter } = setup(
        jsonResponse({
          server: { ...creationResponse.server, owner_membership_id },
          categories: [],
          channels: creationResponse.channels,
        }),
      );
      await expect(adapter.open(detail.id)).rejects.toThrow(
        'El servidor devolvió una respuesta inesperada.',
      );
    },
  );

  it('rejects a listing whose current owner membership is missing', async () => {
    const { owner_membership_id: _owner, ...withoutOwner } =
      creationResponse.server;
    const { adapter } = setup(
      jsonResponse({ servers: [withoutOwner], next_cursor: null }),
    );
    await expect(adapter.list()).rejects.toThrow(
      'El servidor devolvió una respuesta inesperada.',
    );
  });

  it('rejects navigation without the categories collection', async () => {
    const { adapter } = setup(
      jsonResponse({
        server: creationResponse.server,
        channels: navigationFixture.channels,
      }),
    );

    await expect(adapter.open(detail.id)).rejects.toThrow(
      'El servidor devolvió una respuesta inesperada.',
    );
  });

  it('rejects navigation when a channel references an unknown category', async () => {
    const { adapter } = setup(
      jsonResponse({
        server: creationResponse.server,
        categories,
        channels: [
          {
            ...navigationFixture.channels[0],
            category_id: '99999999-9999-4999-8999-999999999999',
          },
        ],
      }),
    );

    await expect(adapter.open(detail.id)).rejects.toThrow(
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

describe('navigation message moderation hint', () => {
  it.each([true, false, undefined])(
    'maps %s without borrowing channel-management authority',
    async (capability) => {
      const navigation = {
        ...navigationFixture,
        categories: [],
        can_delete_channels: true,
        ...(capability === undefined
          ? {}
          : { can_manage_messages: capability }),
      };
      const { adapter } = setup(jsonResponse(navigation));
      await expect(
        adapter.open(creationResponse.server.id),
      ).resolves.toMatchObject({
        canManageMessages: capability === true,
        canDeleteChannels: true,
      });
    },
  );
  it.each([null, 'true', 1, {}, []])(
    'rejects present non-boolean capability %j',
    async (capability) => {
      const { adapter } = setup(
        jsonResponse({
          ...navigationFixture,
          categories: [],
          can_manage_messages: capability,
        }),
      );
      await expect(
        adapter.open(creationResponse.server.id),
      ).rejects.toBeInstanceOf(ServerError);
    },
  );
});

describe('navigation member banning hint', () => {
  it.each([true, false, undefined])(
    'maps %s independently of role authority',
    async (capability) => {
      const { adapter } = setup(
        jsonResponse({
          ...navigationFixture,
          categories: [],
          can_manage_roles: true,
          ...(capability === undefined ? {} : { can_ban_members: capability }),
        }),
      );
      await expect(
        adapter.open(creationResponse.server.id),
      ).resolves.toMatchObject({ canBanMembers: capability === true });
    },
  );
  it.each([null, 'true', 1, {}, []])(
    'rejects non-boolean %j',
    async (capability) => {
      const { adapter } = setup(
        jsonResponse({
          ...navigationFixture,
          categories: [],
          can_ban_members: capability,
        }),
      );
      await expect(
        adapter.open(creationResponse.server.id),
      ).rejects.toBeInstanceOf(ServerError);
    },
  );
});

describe('forbidden words navigation hint', () => {
  it.each([true, false])(
    'maps the dedicated %s capability independently',
    async (capability) => {
      const { adapter } = setup(
        jsonResponse({
          ...navigationFixture,
          categories: [],
          can_manage_forbidden_words: capability,
          can_manage_messages: false,
        }),
      );
      await expect(
        adapter.open(creationResponse.server.id),
      ).resolves.toMatchObject({ canManageForbiddenWords: capability });
    },
  );
  it('rejects malformed capabilities', async () => {
    const { adapter } = setup(
      jsonResponse({
        ...navigationFixture,
        categories: [],
        can_manage_forbidden_words: 'true',
      }),
    );
    await expect(
      adapter.open(creationResponse.server.id),
    ).rejects.toBeInstanceOf(ServerError);
  });
});
