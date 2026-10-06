import {
  ServerError,
  normalizeCategoryName,
  normalizeChannelInput,
  type CreateChannelInput,
  type ServerChannel,
  type ServerDetail,
  type ServerPage,
  type ServersAdapter,
} from './servers';

const SERVERS_PATH = '/api/v1/servers';
const DELETE_TIMEOUT_MS = 15_000;

type GatewayAuthorization = Readonly<{
  accessToken: string;
  userId: string;
}>;

type GatewayServersAdapterOptions = Readonly<{
  apiBaseUrl: string;
  createRequestId?: () => string;
  fetch?: typeof fetch;
  getAuthorization: () => GatewayAuthorization | undefined;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function randomRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  const hex = (length: number) =>
    Array.from({ length }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(
    8 + Math.floor(Math.random() * 4)
  ).toString(16)}${hex(3)}-${hex(12)}`;
}

function unexpectedResponse(): ServerError {
  return new ServerError('El servidor devolvió una respuesta inesperada.');
}

function responseError(status: number): ServerError {
  if (status === 401) {
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  }
  if (status === 403) {
    return new ServerError('No tenés permiso para acceder a este servidor.');
  }
  if (status === 404) {
    return new ServerError('Este servidor no está disponible.');
  }
  if (status === 422) {
    return new ServerError(
      'Revisá los datos del servidor e intentá nuevamente.',
    );
  }
  return new ServerError(
    'No pudimos completar la operación. Intentá nuevamente.',
  );
}

function channelResponseError(status: number): ServerError {
  if (status === 401) {
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  }
  if (status === 403) {
    return new ServerError('No tenés permiso para crear canales acá.');
  }
  if (status === 404) {
    return new ServerError('Este servidor no está disponible.');
  }
  if (status === 409) {
    return new ServerError('Ya existe un canal con ese nombre.');
  }
  if (status === 422) {
    return new ServerError('Revisá los datos del canal e intentá nuevamente.');
  }
  return new ServerError('No pudimos crear el canal. Intentá nuevamente.');
}

function categoryResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('No tenés permiso para crear categorías acá.');
  if (status === 404)
    return new ServerError('Este servidor no está disponible.');
  if (status === 409)
    return new ServerError('Ya existe una categoría con ese nombre.');
  if (status === 422)
    return new ServerError(
      'Revisá el nombre de la categoría e intentá nuevamente.',
    );
  return new ServerError('No pudimos crear la categoría. Intentá nuevamente.');
}

function movementResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('Ya no tenés permiso para mover canales acá.');
  if (status === 404)
    return new ServerError(
      'El canal o la categoría ya no está disponible. Actualizá la lista.',
    );
  if (status === 409)
    return new ServerError(
      'El canal cambió o la categoría ya no admite ese nombre. Actualizá la lista.',
    );
  if (status === 422)
    return new ServerError(
      'Revisá los datos del movimiento e intentá nuevamente.',
    );
  return new ServerError(
    'No pudimos mover el canal. Actualizá la lista antes de intentar de nuevo.',
  );
}

function deletionResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('Ya no tenés permiso para eliminar canales acá.');
  if (status === 404)
    return new ServerError(
      'El canal ya no está disponible. Actualizá la lista.',
    );
  if (status === 409)
    return new ServerError(
      'El nombre del canal cambió o no coincide. Actualizá la lista.',
    );
  if (status === 422)
    return new ServerError('Revisá el nombre del canal e intentá nuevamente.');
  return new ServerError(
    'No pudimos confirmar la eliminación. Actualizá la lista antes de intentar de nuevo.',
  );
}

function parseChannel(value: unknown): ServerDetail['channels'][number] {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    (value.kind !== 'text' && value.kind !== 'voice') ||
    (value.topic !== undefined && typeof value.topic !== 'string') ||
    (value.category_id !== null && typeof value.category_id !== 'string') ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1
  ) {
    throw unexpectedResponse();
  }
  return {
    id: value.id,
    name: value.name,
    kind: value.kind,
    ...(value.topic ? { topic: value.topic } : {}),
    ...(typeof value.category_id === 'string'
      ? { categoryId: value.category_id }
      : {}),
    version: value.version,
  };
}

function parseCategory(value: unknown): ServerDetail['categories'][number] {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string'
  ) {
    throw unexpectedResponse();
  }
  return { id: value.id, name: value.name };
}

function parseDetailWithCategories(
  value: unknown,
  categories: ServerDetail['categories'],
): ServerDetail {
  if (
    !isRecord(value) ||
    !isRecord(value.server) ||
    !Array.isArray(value.channels)
  ) {
    throw unexpectedResponse();
  }
  const { server } = value;
  if (
    typeof server.id !== 'string' ||
    typeof server.name !== 'string' ||
    (server.icon_url !== null &&
      server.icon_url !== undefined &&
      typeof server.icon_url !== 'string') ||
    (value.can_delete_channels !== undefined &&
      typeof value.can_delete_channels !== 'boolean')
  ) {
    throw unexpectedResponse();
  }
  return {
    id: server.id,
    name: server.name,
    ...(typeof server.icon_url === 'string'
      ? { iconUrl: server.icon_url }
      : {}),
    categories,
    channels: value.channels.map(parseChannel),
    ...(typeof value.can_delete_channels === 'boolean'
      ? { canDeleteChannels: value.can_delete_channels }
      : {}),
  };
}

/** Keeps the older create response compatible when it omits category navigation. */
function parseCreatedDetail(value: unknown): ServerDetail {
  if (!isRecord(value)) throw unexpectedResponse();
  let categories: ServerDetail['categories'] = [];
  if (Array.isArray(value.categories)) {
    categories = value.categories.map(parseCategory);
  } else if (value.categories !== undefined) {
    throw unexpectedResponse();
  }
  return parseDetailWithCategories(value, categories);
}

/**
 * Navigation must be complete: otherwise categorized channels would disappear
 * from every rendered group while appearing to have loaded successfully.
 */
function parseNavigationDetail(value: unknown): ServerDetail {
  if (!isRecord(value) || !Array.isArray(value.categories)) {
    throw unexpectedResponse();
  }
  const categories = value.categories.map(parseCategory);
  const detail = parseDetailWithCategories(value, categories);
  const categoryIds = new Set(categories.map((category) => category.id));
  if (
    detail.channels.some(
      (channel) => channel.categoryId && !categoryIds.has(channel.categoryId),
    )
  ) {
    throw unexpectedResponse();
  }
  return detail;
}

function parseServerPage(value: unknown): ServerPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.servers) ||
    (value.next_cursor !== null && typeof value.next_cursor !== 'string')
  ) {
    throw unexpectedResponse();
  }
  return {
    servers: value.servers.map((entry: unknown) => {
      if (
        !isRecord(entry) ||
        typeof entry.id !== 'string' ||
        typeof entry.name !== 'string' ||
        (entry.icon_url !== null && typeof entry.icon_url !== 'string')
      ) {
        throw unexpectedResponse();
      }
      return {
        id: entry.id,
        name: entry.name,
        ...(typeof entry.icon_url === 'string'
          ? { iconUrl: entry.icon_url }
          : {}),
      };
    }),
    nextCursor: value.next_cursor,
  };
}

function parseCreatedChannel(value: unknown): ServerChannel {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    (value.kind !== 'text' && value.kind !== 'voice') ||
    typeof value.topic !== 'string' ||
    (value.category_id !== null &&
      value.category_id !== undefined &&
      typeof value.category_id !== 'string') ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1
  ) {
    throw unexpectedResponse();
  }
  return {
    id: value.id,
    name: value.name,
    kind: value.kind,
    ...(value.topic ? { topic: value.topic } : {}),
    ...(typeof value.category_id === 'string'
      ? { categoryId: value.category_id }
      : {}),
    version: value.version,
  };
}

function parseCreatedCategory(
  value: unknown,
): ServerDetail['categories'][number] {
  return parseCategory(value);
}

async function readDetail(
  response: Response,
  expectedStatuses: readonly number[],
  parse: (value: unknown) => ServerDetail,
) {
  if (!expectedStatuses.includes(response.status)) {
    throw responseError(response.status);
  }
  try {
    return parse(await response.json());
  } catch (error) {
    if (error instanceof ServerError) throw error;
    throw unexpectedResponse();
  }
}

async function readChannel(
  response: Response,
  expectedStatuses: readonly number[],
  errorForStatus: (status: number) => ServerError,
) {
  if (!expectedStatuses.includes(response.status)) {
    throw errorForStatus(response.status);
  }
  try {
    return parseCreatedChannel(await response.json());
  } catch (error) {
    if (error instanceof ServerError) throw error;
    throw unexpectedResponse();
  }
}

async function readCategory(response: Response) {
  if (response.status !== 201) {
    throw categoryResponseError(response.status);
  }
  try {
    return parseCreatedCategory(await response.json());
  } catch (error) {
    if (error instanceof ServerError) throw error;
    throw unexpectedResponse();
  }
}

export function createGatewayServersAdapter({
  apiBaseUrl,
  createRequestId = randomRequestId,
  fetch: fetchImplementation = globalThis.fetch,
  getAuthorization,
}: GatewayServersAdapterOptions): ServersAdapter {
  const serversUrl = `${apiBaseUrl.replace(/\/$/, '')}${SERVERS_PATH}`;

  function authorization(): GatewayAuthorization {
    const current = getAuthorization();
    if (!current) {
      throw new ServerError('La sesión terminó. Volvé a iniciar sesión.');
    }
    return current;
  }

  async function authorizedFetch(url: string, init: RequestInit) {
    const { accessToken } = authorization();
    try {
      return await fetchImplementation(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          ...init.headers,
        },
      });
    } catch {
      throw new ServerError('No pudimos comunicarnos con el servidor.');
    }
  }

  async function request(
    url: string,
    init: RequestInit,
    expectedStatuses: readonly number[],
    parse: (value: unknown) => ServerDetail,
  ): Promise<ServerDetail> {
    const response = await authorizedFetch(url, init);
    return readDetail(response, expectedStatuses, parse);
  }

  return {
    async list(cursor = null) {
      const url = cursor
        ? `${serversUrl}?limit=50&cursor=${encodeURIComponent(cursor)}`
        : `${serversUrl}?limit=50`;
      const response = await authorizedFetch(url, { method: 'GET' });
      if (response.status !== 200) throw responseError(response.status);
      try {
        return parseServerPage(await response.json());
      } catch (error) {
        if (error instanceof ServerError) throw error;
        throw unexpectedResponse();
      }
    },
    async open(id) {
      return request(
        `${serversUrl}/${encodeURIComponent(id)}`,
        { method: 'GET' },
        [200],
        parseNavigationDetail,
      );
    },
    async create(name) {
      const server = await request(
        serversUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            icon_url: null,
            request_id: createRequestId(),
          }),
        },
        [200, 201],
        parseCreatedDetail,
      );
      return server;
    },
    async createCategory(serverId, name) {
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/categories`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: normalizeCategoryName(name) }),
        },
      );
      return readCategory(response);
    },
    async createChannel(serverId, input: CreateChannelInput) {
      const channel = normalizeChannelInput(input);
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/channels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: channel.name,
            kind: channel.kind,
            topic: channel.topic ?? '',
            category_id: channel.categoryId ?? null,
          }),
        },
      );
      return readChannel(response, [201], channelResponseError);
    },
    /**
     * Send one optimistic placement update.  A timeout or transport failure is
     * intentionally not retried because Servers may already have committed the
     * move; callers must reload navigation before another attempt.
     */
    async moveChannel(serverId, channelId, categoryId, version) {
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category_id: categoryId, version }),
        },
      );
      return readChannel(response, [200], movementResponseError);
    },
    /** Bound one destructive attempt; a timeout does not prove rollback. */
    async deleteChannel(serverId, channelId, confirmName) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), DELETE_TIMEOUT_MS);
      try {
        const response = await authorizedFetch(
          `${serversUrl}/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`,
          {
            method: 'DELETE',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirm_channel_name: confirmName }),
          },
        );
        if (response.status !== 200)
          throw deletionResponseError(response.status);
        const result: unknown = await response.json();
        if (controller.signal.aborted)
          throw new ServerError(
            'La solicitud tardó demasiado. Actualizá los canales antes de intentar de nuevo.',
          );
        if (
          !isRecord(result) ||
          result.channel_id !== channelId ||
          result.server_id !== serverId ||
          typeof result.requested_at !== 'string'
        )
          throw unexpectedResponse();
      } catch (error) {
        if (controller.signal.aborted)
          throw new ServerError(
            'La solicitud tardó demasiado. Actualizá los canales antes de intentar de nuevo.',
          );
        if (error instanceof ServerError) throw error;
        throw unexpectedResponse();
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
