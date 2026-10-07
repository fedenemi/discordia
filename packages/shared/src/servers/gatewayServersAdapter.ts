import {
  ServerError,
  normalizeCategoryName,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
  type CreateServerInput,
  type CreateChannelInput,
  type ApplyMemberMuteInput,
  type CurrentMemberMute,
  type ModeratableMemberPage,
  type ServerChannel,
  type ServerDetail,
  type ServerPage,
  type ServersAdapter,
  type UpdateChannelInput,
} from './servers';

const SERVERS_PATH = '/api/v1/servers';
const DELETE_TIMEOUT_MS = 15_000;

type GatewayAuthorization = Readonly<{
  accessToken: string;
  userId: string;
}>;

type GatewayServersAdapterOptions = Readonly<{
  apiBaseUrl: string;
  createMultipartFormData?: (input: CreateServerInput) => FormData;
  fetch?: typeof fetch;
  getAuthorization: () => GatewayAuthorization | undefined;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpectedResponse(outcomeUncertain = false): ServerError {
  return new ServerError(
    'El servidor devolvió una respuesta inesperada.',
    outcomeUncertain,
  );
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

async function hasExactServerDetail(
  response: Response,
  expectedDetail: string,
): Promise<boolean> {
  // These exact Servers errors are emitted before server creation. A generic
  // Gateway/upstream 502 or 503 cannot prove rollback and must keep the request ID.
  try {
    const body: unknown = await response.clone().json();
    return isRecord(body) && body.detail === expectedDetail;
  } catch {
    return false;
  }
}

async function createResponseError(response: Response): Promise<ServerError> {
  const { status } = response;
  if (status === 401) {
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  }
  if (status === 403) {
    return new ServerError('No tenés permiso para crear servidores.');
  }
  if (status === 422) {
    return new ServerError(
      'Revisá los datos del servidor e intentá nuevamente.',
    );
  }
  if (status === 502) {
    return new ServerError(
      'No pudimos subir la imagen en este momento. Intentá nuevamente.',
      !(await hasExactServerDetail(response, 'Server icon upload failed')),
    );
  }
  if (status === 503) {
    return new ServerError(
      'La carga de imágenes no está disponible por ahora.',
      !(await hasExactServerDetail(
        response,
        'Server icon uploads are unavailable',
      )),
    );
  }
  return new ServerError(
    'No pudimos completar la creación del servidor. Intentá nuevamente.',
    status >= 500,
  );
}

function defaultCreateMultipartFormData(input: CreateServerInput): FormData {
  const form = new FormData();
  form.append('name', input.name);
  form.append('request_id', input.requestId);
  if (input.icon) {
    if (input.icon.kind !== 'web') {
      throw new ServerError('No pudimos preparar la imagen seleccionada.');
    }
    form.append('icon', input.icon.data, input.icon.fileName);
  }
  return form;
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

function updateResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('No tenés permiso para editar canales acá.');
  if (status === 404) return new ServerError('El canal ya no está disponible.');
  if (status === 409)
    return new ServerError(
      'El canal fue modificado por otra persona. Actualizá y volvé a intentar.',
    );
  if (status === 422)
    return new ServerError('Revisá los datos del canal e intentá nuevamente.');
  return new ServerError('No pudimos guardar los cambios. Intentá nuevamente.');
}

function moderationResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('Ya no tenés permiso para moderar miembros acá.');
  if (status === 404)
    return new ServerError('El miembro o el mute ya no está disponible.');
  if (status === 409)
    return new ServerError(
      'El mute cambió. Actualizá los miembros antes de intentar de nuevo.',
    );
  if (status === 422)
    return new ServerError('Revisá la duración del mute e intentá nuevamente.');
  return new ServerError(
    'No pudimos completar la moderación. Intentá nuevamente.',
    status >= 500,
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
      typeof value.can_delete_channels !== 'boolean') ||
    (value.can_moderate_members !== undefined &&
      typeof value.can_moderate_members !== 'boolean')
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
    ...(typeof value.can_moderate_members === 'boolean'
      ? { canModerateMembers: value.can_moderate_members }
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

function parseModeratableMemberPage(value: unknown): Readonly<{
  members: readonly (ModeratableMemberPage['members'][number] &
    Readonly<{ userId: string }>)[];
  nextCursor: string | null;
}> {
  if (
    !isRecord(value) ||
    !Array.isArray(value.members) ||
    (value.next_cursor !== null && typeof value.next_cursor !== 'string')
  )
    throw unexpectedResponse();
  return {
    members: value.members.map((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry.membership_id !== 'string' ||
        typeof entry.user_id !== 'string'
      )
        throw unexpectedResponse();
      const mute = entry.current_mute;
      let currentMute = null;
      if (mute !== null) {
        if (!isRecord(mute)) throw unexpectedResponse();
        const id = mute.id;
        const expiresAt = mute.expires_at;
        if (typeof id !== 'string' || typeof expiresAt !== 'string') {
          throw unexpectedResponse();
        }
        currentMute = { id, expiresAt };
      }
      return {
        membershipId: entry.membership_id,
        userId: entry.user_id,
        displayName: 'Miembro',
        currentMute,
      };
    }),
    nextCursor: value.next_cursor,
  };
}

function parseMute(
  value: unknown,
): CurrentMemberMute & Readonly<{ membershipId: string }> {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.membership_id !== 'string' ||
    typeof value.expires_at !== 'string'
  )
    throw unexpectedResponse();
  return {
    id: value.id,
    membershipId: value.membership_id,
    expiresAt: value.expires_at,
  };
}

function parseProfileNames(value: unknown): ReadonlyMap<string, string> {
  if (!Array.isArray(value)) throw unexpectedResponse();
  const names = new Map<string, string>();
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.user_id !== 'string' ||
      typeof entry.name !== 'string'
    )
      throw unexpectedResponse();
    names.set(entry.user_id, entry.name);
  }
  return names;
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
  serverCreation = false,
) {
  if (!expectedStatuses.includes(response.status)) {
    throw serverCreation
      ? await createResponseError(response)
      : responseError(response.status);
  }
  try {
    return parse(await response.json());
  } catch (error) {
    if (serverCreation) throw unexpectedResponse(true);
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

async function readUpdatedChannel(response: Response) {
  if (response.status !== 200) {
    throw updateResponseError(response.status);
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
  createMultipartFormData = defaultCreateMultipartFormData,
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
      throw new ServerError('No pudimos comunicarnos con el servidor.', true);
    }
  }

  async function request(
    url: string,
    init: RequestInit,
    expectedStatuses: readonly number[],
    parse: (value: unknown) => ServerDetail,
    serverCreation = false,
  ): Promise<ServerDetail> {
    const response = await authorizedFetch(url, init);
    return readDetail(response, expectedStatuses, parse, serverCreation);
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
    async create(input) {
      const init: RequestInit = input.icon
        ? { method: 'POST', body: createMultipartFormData(input) }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: input.name,
              icon_url: null,
              request_id: input.requestId,
            }),
          };
      return request(serversUrl, init, [200, 201], parseCreatedDetail, true);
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
    async updateChannel(
      serverId: string,
      channelId: string,
      input: UpdateChannelInput,
    ) {
      const normalized = normalizeUpdateChannelInput(input);
      const body: Record<string, unknown> = { version: normalized.version };
      if (normalized.name !== undefined) body.name = normalized.name;
      if (normalized.topic !== undefined) body.topic = normalized.topic;
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      return readUpdatedChannel(response);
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
    async listModeratableMembers(serverId, cursor = null) {
      const suffix = cursor
        ? `?limit=50&cursor=${encodeURIComponent(cursor)}`
        : '?limit=50';
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/moderation/members${suffix}`,
        { method: 'GET' },
      );
      if (response.status !== 200)
        throw moderationResponseError(response.status);
      try {
        const page = parseModeratableMemberPage(await response.json());
        const profiles = await authorizedFetch(
          `${apiBaseUrl.replace(/\/$/, '')}/api/v1/users/profile-names`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_ids: page.members.map((member) => member.userId),
            }),
          },
        );
        if (profiles.status !== 200)
          throw moderationResponseError(profiles.status);
        const names = parseProfileNames(await profiles.json());
        return {
          members: page.members.map(({ userId, ...member }) => ({
            ...member,
            displayName: names.get(userId) ?? 'Miembro',
          })),
          nextCursor: page.nextCursor,
        };
      } catch (error) {
        if (error instanceof ServerError) throw error;
        throw unexpectedResponse();
      }
    },
    async applyMemberMute(serverId, membershipId, input: ApplyMemberMuteInput) {
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/mutes`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            request_id: input.requestId,
            expires_at: input.expiresAt,
            reason: input.reason ?? null,
          }),
        },
      );
      if (response.status !== 200 && response.status !== 201)
        throw moderationResponseError(response.status);
      try {
        return parseMute(await response.json());
      } catch {
        throw unexpectedResponse(true);
      }
    },
    async revokeMemberMute(serverId, membershipId, muteId) {
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/members/${encodeURIComponent(membershipId)}/mutes/${encodeURIComponent(muteId)}`,
        { method: 'DELETE' },
      );
      if (response.status !== 204)
        throw moderationResponseError(response.status);
    },
  };
}
