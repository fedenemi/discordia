import { createGatewayServerMetricsAdapter } from './serverMetrics';
import { createGatewayForbiddenWordsAdapter } from './gatewayForbiddenWordsAdapter';
import {
  createGatewayCustomEmojisAdapter,
  type CustomEmojiMultipartEncoder,
} from './gatewayCustomEmojisAdapter';
import {
  ServerError,
  isNavigationOrderVersion,
  normalizeCategoryName,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
  type CreateServerInput,
  type CreateChannelInput,
  type ServerChannel,
  type ServerDetail,
  type ServerPage,
  type ServerSummary,
  type ServersAdapter,
  type ReorderNavigationInput,
  type ReorderNavigationResult,
  type UpdateChannelInput,
} from './servers';
import type { NavigationLiveAdapter } from './navigationLive';
import { settingsProjection } from './settings';
import {
  createGatewaySettingsAdapter,
  type SettingsMultipartEncoder,
} from './gatewaySettingsAdapter';
import type { SettingsLiveAdapter } from './settingsLive';

import { createGatewayMembershipAdapter } from './membership';
import { createGatewayServerDeletionAdapter } from './gatewayServerDeletionAdapter';
import { ServerDeletionError } from './serverDeletion';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SERVERS_PATH = '/api/v1/servers';
const DELETE_TIMEOUT_MS = 15_000;

type GatewayAuthorization = Readonly<{
  accessToken: string;
  userId: string;
}>;

type GatewayServersAdapterOptions = Readonly<{
  apiBaseUrl: string;
  navigationLive?: NavigationLiveAdapter;
  settingsLive?: SettingsLiveAdapter;
  settingsMultipart?: SettingsMultipartEncoder;
  customEmojiMultipart?: CustomEmojiMultipartEncoder;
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
    return new ServerError(
      'La sesión terminó. Volvé a iniciar sesión.',
      false,
      true,
    );
  }
  if (status === 403) {
    return new ServerError(
      'No tenés permiso para acceder a este servidor.',
      false,
      true,
    );
  }
  if (status === 404) {
    return new ServerError('Este servidor no está disponible.', false, true);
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

function orderingResponseError(status: number): ServerError {
  if (status === 401)
    return new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  if (status === 403)
    return new ServerError('Ya no tenés permiso para reordenar canales acá.');
  if (status === 404)
    return new ServerError(
      'El canal o la categoría ya no está disponible. Actualizá la lista.',
    );
  if (status === 409)
    return new ServerError(
      'El orden cambió en otro dispositivo. Actualizá la lista antes de intentar de nuevo.',
    );
  if (status === 422)
    return new ServerError(
      'Esa posición ya no está disponible. Actualizá la lista.',
    );
  return new ServerError(
    'No pudimos confirmar el nuevo orden. Actualizá la lista antes de intentar de nuevo.',
    status >= 500,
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

function parseChannel(value: unknown): ServerDetail['channels'][number] {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    (value.kind !== 'text' && value.kind !== 'voice') ||
    (value.topic !== undefined && typeof value.topic !== 'string') ||
    (value.category_id !== null && typeof value.category_id !== 'string') ||
    typeof value.position !== 'number' ||
    !Number.isSafeInteger(value.position) ||
    value.position < 0 ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    ('can_send_messages' in value &&
      typeof value.can_send_messages !== 'boolean')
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
    position: value.position,
    version: value.version,
    // Only a refusal is kept: a Servers build without the hint and an allowed
    // channel both leave the composer enabled.
    ...(value.can_send_messages === false ? { canSendMessages: false } : {}),
  };
}

/**
 * The member's own mute deadline. A Servers build without the field and `null`
 * both mean "not muted", so neither restricts the composer.
 */
function muteProjection(
  value: Record<string, unknown>,
): Pick<ServerDetail, 'muteExpiresAt'> {
  const deadline = value.mute_expires_at;
  if (deadline === undefined || deadline === null) return {};
  if (typeof deadline !== 'string' || !Number.isFinite(Date.parse(deadline)))
    throw unexpectedResponse();
  return { muteExpiresAt: deadline };
}

function parseCategory(value: unknown): ServerDetail['categories'][number] {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.position !== 'number' ||
    !Number.isInteger(value.position) ||
    value.position < 0
  ) {
    throw unexpectedResponse();
  }
  return { id: value.id, name: value.name, position: value.position };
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
    typeof server.owner_membership_id !== 'string' ||
    !UUID.test(server.owner_membership_id) ||
    (server.icon_url !== null &&
      server.icon_url !== undefined &&
      typeof server.icon_url !== 'string') ||
    (value.can_delete_channels !== undefined &&
      typeof value.can_delete_channels !== 'boolean') ||
    typeof value.order_version !== 'string' ||
    !isNavigationOrderVersion(value.order_version) ||
    ('can_manage_messages' in value &&
      typeof value.can_manage_messages !== 'boolean') ||
    ('can_manage_forbidden_words' in value &&
      typeof value.can_manage_forbidden_words !== 'boolean') ||
    ('can_ban_members' in value &&
      typeof value.can_ban_members !== 'boolean') ||
    ('can_view_metrics' in value &&
      typeof value.can_view_metrics !== 'boolean') ||
    ('can_manage_server_settings' in value &&
      typeof value.can_manage_server_settings !== 'boolean') ||
    ('can_manage_channel_permissions' in value &&
      typeof value.can_manage_channel_permissions !== 'boolean')
  ) {
    throw unexpectedResponse();
  }
  const channels = value.channels.map(parseChannel);
  return {
    id: server.id,
    name: server.name,
    ownerMembershipId: server.owner_membership_id,
    ...settingsProjection(server),
    canManageServerSettings: value.can_manage_server_settings === true,
    canViewMetrics: value.can_view_metrics === true,
    ...(typeof value.can_manage_channel_permissions === 'boolean'
      ? { canManageChannelPermissions: value.can_manage_channel_permissions }
      : {}),
    ...(typeof server.icon_url === 'string'
      ? { iconUrl: server.icon_url }
      : {}),
    orderVersion: value.order_version,
    categories: [...categories].sort(
      (left, right) => left.position - right.position,
    ),
    channels: [...channels].sort(
      (left, right) => left.position - right.position,
    ),
    canManageMessages: value.can_manage_messages === true,
    canManageForbiddenWords:
      value.can_manage_forbidden_words === true ||
      (value.can_manage_forbidden_words === undefined &&
        (value.can_manage_server_settings === true ||
          value.can_manage_messages === true)),
    canBanMembers: value.can_ban_members === true,
    ...(typeof value.can_delete_channels === 'boolean'
      ? { canDeleteChannels: value.can_delete_channels }
      : {}),
  };
}

function hasDensePositions(items: readonly { position: number }[]): boolean {
  return (
    new Set(items.map(({ position }) => position)).size === items.length &&
    items.every(({ position }) => position < items.length)
  );
}

/**
 * Creation acknowledges a committed server, not a navigation snapshot. Its
 * bootstrap channels omit category and version metadata, and replay can follow
 * later channel edits. Only the subsequent navigation GET supplies those facts.
 */
function parseCreatedServer(value: unknown): ServerSummary {
  if (!isRecord(value) || !isRecord(value.server)) {
    throw unexpectedResponse();
  }
  const { server } = value;
  if (
    typeof server.id !== 'string' ||
    !server.id ||
    typeof server.name !== 'string' ||
    typeof server.owner_membership_id !== 'string' ||
    !UUID.test(server.owner_membership_id) ||
    (server.icon_url !== null &&
      server.icon_url !== undefined &&
      typeof server.icon_url !== 'string')
  ) {
    throw unexpectedResponse();
  }
  return {
    id: server.id,
    name: server.name,
    ownerMembershipId: server.owner_membership_id,
    ...settingsProjection(server),
    ...(typeof server.icon_url === 'string'
      ? { iconUrl: server.icon_url }
      : {}),
  };
}

/**
 * Every visible channel needs its category row for complete grouping. Hidden
 * channels legitimately leave gaps in persisted channel positions; preserve
 * that ordering rather than renumbering the authorized subset. Categories are
 * still complete and dense, and duplicate positions in one group remain invalid.
 */
function parseNavigationDetail(value: unknown): ServerDetail {
  if (!isRecord(value) || !Array.isArray(value.categories)) {
    throw unexpectedResponse();
  }
  const categories = value.categories.map(parseCategory);
  const detail = parseDetailWithCategories(value, categories);
  const categoryIds = new Set(categories.map((category) => category.id));
  if (
    !hasDensePositions(detail.categories) ||
    detail.channels.some(
      (channel) => channel.categoryId && !categoryIds.has(channel.categoryId),
    )
  ) {
    throw unexpectedResponse();
  }
  for (const categoryId of [null, ...categoryIds]) {
    const group = detail.channels.filter(
      (channel) => (channel.categoryId ?? null) === categoryId,
    );
    if (new Set(group.map((channel) => channel.position)).size !== group.length)
      throw unexpectedResponse();
  }
  return { ...detail, ...muteProjection(value) };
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
        typeof entry.owner_membership_id !== 'string' ||
        !UUID.test(entry.owner_membership_id) ||
        (entry.icon_url !== null && typeof entry.icon_url !== 'string')
      ) {
        throw unexpectedResponse();
      }
      return {
        id: entry.id,
        name: entry.name,
        ownerMembershipId: entry.owner_membership_id,
        ...settingsProjection(entry),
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
    typeof value.position !== 'number' ||
    !Number.isInteger(value.position) ||
    value.position < 0 ||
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
    position: value.position,
    version: value.version,
  };
}

function parseReorderNavigationResult(value: unknown): ReorderNavigationResult {
  if (
    !isRecord(value) ||
    (value.resource_type !== 'category' && value.resource_type !== 'channel') ||
    typeof value.resource_id !== 'string' ||
    (value.category_id !== null && typeof value.category_id !== 'string') ||
    typeof value.position !== 'number' ||
    !Number.isInteger(value.position) ||
    value.position < 0 ||
    typeof value.order_version !== 'string' ||
    !isNavigationOrderVersion(value.order_version)
  ) {
    throw unexpectedResponse(true);
  }
  return {
    resourceType: value.resource_type,
    resourceId: value.resource_id,
    categoryId: value.category_id,
    position: value.position,
    orderVersion: value.order_version,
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

/** A malformed acknowledgement cannot prove rollback, so retain the request ID. */
async function readCreatedServer(response: Response): Promise<ServerSummary> {
  if (response.status !== 200 && response.status !== 201) {
    throw await createResponseError(response);
  }
  try {
    return parseCreatedServer(await response.json());
  } catch {
    throw unexpectedResponse(true);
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

async function readReorderNavigation(
  response: Response,
  input: ReorderNavigationInput,
): Promise<ReorderNavigationResult> {
  if (response.status !== 200) throw orderingResponseError(response.status);
  try {
    const result = parseReorderNavigationResult(await response.json());
    const categoryId =
      input.resourceType === 'channel' ? input.categoryId : null;
    if (
      result.resourceType !== input.resourceType ||
      result.resourceId !== input.resourceId ||
      result.categoryId !== categoryId ||
      result.position !== input.position ||
      BigInt(result.orderVersion) < BigInt(input.orderVersion)
    ) {
      throw unexpectedResponse(true);
    }
    return result;
  } catch (error) {
    if (error instanceof ServerError) throw error;
    throw unexpectedResponse(true);
  }
}

export function createGatewayServersAdapter({
  apiBaseUrl,
  navigationLive,
  settingsLive,
  settingsMultipart,
  customEmojiMultipart,
  createMultipartFormData = defaultCreateMultipartFormData,
  fetch: fetchImplementation = globalThis.fetch,
  getAuthorization,
}: GatewayServersAdapterOptions): ServersAdapter {
  const serversUrl = `${apiBaseUrl.replace(/\/$/, '')}${SERVERS_PATH}`;

  function authorization(): GatewayAuthorization {
    const current = getAuthorization();
    if (!current) {
      throw new ServerError(
        'La sesión terminó. Volvé a iniciar sesión.',
        false,
        true,
      );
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
  ): Promise<ServerDetail> {
    const response = await authorizedFetch(url, init);
    return readDetail(response, expectedStatuses, parse);
  }

  return {
    deletion: createGatewayServerDeletionAdapter(serversUrl, (url, init) => {
      if (!getAuthorization())
        return Promise.reject(new ServerDeletionError('session_expired'));
      return authorizedFetch(url, init);
    }),
    membership: createGatewayMembershipAdapter(serversUrl, authorizedFetch),
    navigationLive,
    settingsLive,
    metrics: createGatewayServerMetricsAdapter({
      apiBaseUrl,
      getAuthorization,
      fetch: fetchImplementation,
    }),
    settings: createGatewaySettingsAdapter({
      apiBaseUrl,
      getAuthorization,
      fetch: fetchImplementation,
      settingsMultipart,
    }),
    forbiddenWords: createGatewayForbiddenWordsAdapter({
      apiBaseUrl,
      getAuthorization,
      fetch: fetchImplementation,
    }),
    customEmojis: createGatewayCustomEmojisAdapter({
      apiBaseUrl,
      getAuthorization,
      fetch: fetchImplementation,
      multipart: customEmojiMultipart,
    }),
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
    async open(id, signal) {
      return request(
        `${serversUrl}/${encodeURIComponent(id)}`,
        { method: 'GET', ...(signal ? { signal } : {}) },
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
      const response = await authorizedFetch(serversUrl, init);
      return readCreatedServer(response);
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
    /**
     * Submit one position against the observed server revision. The client does
     * not retry or synthesize surrounding positions because a lost response may
     * already have committed; navigation must be read again after acknowledgement.
     */
    async reorderNavigation(serverId, input) {
      const response = await authorizedFetch(
        `${serversUrl}/${encodeURIComponent(serverId)}/navigation-order`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            resource_type: input.resourceType,
            resource_id: input.resourceId,
            ...(input.resourceType === 'channel'
              ? { category_id: input.categoryId }
              : {}),
            position: input.position,
            order_version: input.orderVersion,
          }),
        },
      );
      return readReorderNavigation(response, input);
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
  };
}
