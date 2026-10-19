import { getSessionState, subscribeToSession } from '../auth/activeSession';
import {
  ServerError,
  isNavigationOrderVersion,
  normalizeCategoryName,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
  validateCategoryName,
  validateChannelName,
  validateChannelTopic,
  validateServerIcon,
  validateServerName,
  type CreateServerInput,
  type CreateChannelInput,
  type ServerDetail,
  type ServersAdapter,
  type UpdateChannelInput,
} from './servers';

let servers: readonly ServerDetail[] = [];
let owner = getSessionState().user;
let generation = 0;
let nextId = 0;
let nextChannelId = 0;
let nextCategoryId = 0;

function mockOwnerMembershipId(): string {
  return '00000000-0000-4000-8000-000000000001';
}

// A logout or user switch also invalidates work still waiting on the mock delay.
subscribeToSession(() => {
  const user = getSessionState().user;
  if (owner === user) return;
  owner = user;
  generation += 1;
  servers = [];
});

async function waitForSession(): Promise<void> {
  const started = generation;
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 200));
  if (!owner || started !== generation) {
    throw new ServerError('La sesión terminó. Volvé a iniciar sesión.');
  }
}

function advanceOrderVersion(server: ServerDetail): string {
  return (BigInt(server.orderVersion) + 1n).toString();
}

function inChannelGroup(
  channel: ServerDetail['channels'][number],
  categoryId: string | null,
): boolean {
  return (channel.categoryId ?? null) === categoryId;
}

function positionedChannels(
  channels: readonly ServerDetail['channels'][number][],
): ServerDetail['channels'] {
  return channels.map((channel, position) => ({ ...channel, position }));
}

function replaceChannelGroups(
  server: ServerDetail,
  groups: readonly (readonly ServerDetail['channels'][number][])[],
): ServerDetail['channels'] {
  const replacements = new Map(
    groups.flatMap((group) =>
      positionedChannels(group).map((channel) => [channel.id, channel]),
    ),
  );
  return server.channels
    .map((channel) => replacements.get(channel.id) ?? channel)
    .sort((left, right) => left.position - right.position);
}

/** Ephemeral UI fixture; never uploads files or calls a backend. */
export const mockServersAdapter: ServersAdapter = {
  async list() {
    await waitForSession();
    return {
      servers: servers.map(({ id, name, ownerMembershipId }) => ({
        id,
        name,
        ownerMembershipId,
      })),
      nextCursor: null,
    };
  },
  async open(id) {
    await waitForSession();
    const server = servers.find((item) => item.id === id);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    return server;
  },
  async create(input: CreateServerInput) {
    const nameError = validateServerName(input.name);
    if (nameError) throw new ServerError(nameError);
    const iconError = input.icon ? validateServerIcon(input.icon) : undefined;
    if (iconError) throw new ServerError(iconError);
    await waitForSession();
    const id = `demo-server-${++nextId}`;
    const server: ServerDetail = {
      id,
      name: input.name.trim(),
      ownerMembershipId: mockOwnerMembershipId(),
      orderVersion: '1',
      canDeleteChannels: true,
      categories: [],
      channels: [
        {
          id: `${id}-text`,
          name: 'general',
          kind: 'text' as const,
          position: 0,
          version: 1,
        },
        {
          id: `${id}-voice`,
          name: 'general-voice',
          kind: 'voice' as const,
          position: 1,
          version: 1,
        },
      ],
    };
    servers = [...servers, server];
    return {
      id: server.id,
      name: server.name,
      ownerMembershipId: server.ownerMembershipId,
    };
  },
  async createCategory(serverId, name) {
    const error = validateCategoryName(name);
    if (error) throw new ServerError(error);
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    const normalized = normalizeCategoryName(name);
    if (server.categories.some((category) => category.name === normalized)) {
      throw new ServerError('Ya existe una categoría con ese nombre.');
    }
    const category = {
      id: `demo-category-${++nextCategoryId}`,
      name: normalized,
      position: server.categories.length,
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            orderVersion: advanceOrderVersion(item),
            categories: [...item.categories, category],
          }
        : item,
    );
    return category;
  },
  async createChannel(serverId, input: CreateChannelInput) {
    const nameError = validateChannelName(input.name);
    if (nameError) throw new ServerError(nameError);
    const topicError = validateChannelTopic(input.topic ?? '');
    if (topicError) throw new ServerError(topicError);
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    const normalized = normalizeChannelInput(input);
    if (
      normalized.categoryId &&
      !server.categories.some(
        (category) => category.id === normalized.categoryId,
      )
    ) {
      throw new ServerError('La categoría no está disponible.');
    }
    const duplicate = server.channels.some(
      (channel) =>
        channel.name.toLowerCase() === normalized.name &&
        channel.categoryId === normalized.categoryId,
    );
    if (duplicate) throw new ServerError('Ya existe un canal con ese nombre.');
    const channel = {
      id: `demo-channel-${++nextChannelId}`,
      name: normalized.name,
      kind: normalized.kind,
      position: server.channels.filter((item) =>
        inChannelGroup(item, normalized.categoryId ?? null),
      ).length,
      version: 1,
      ...(normalized.topic ? { topic: normalized.topic } : {}),
      ...(normalized.categoryId ? { categoryId: normalized.categoryId } : {}),
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            orderVersion: advanceOrderVersion(item),
            channels: [...item.channels, channel],
          }
        : item,
    );
    return channel;
  },
  async updateChannel(serverId, channelId, input: UpdateChannelInput) {
    const nameError =
      input.name !== undefined ? validateChannelName(input.name) : undefined;
    if (nameError) throw new ServerError(nameError);
    const topicError =
      input.topic !== undefined ? validateChannelTopic(input.topic) : undefined;
    if (topicError) throw new ServerError(topicError);
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    const channel = server?.channels.find((item) => item.id === channelId);
    if (!server || !channel)
      throw new ServerError('El canal ya no está disponible.');
    if (!server.canDeleteChannels)
      throw new ServerError('No tenés permiso para editar canales acá.');
    if (channel.version !== input.version)
      throw new ServerError(
        'El canal fue modificado por otra persona. Actualizá y volvé a intentar.',
      );
    const normalized = normalizeUpdateChannelInput(input);
    const newName = normalized.name ?? channel.name;
    if (normalized.name !== undefined && normalized.name !== channel.name) {
      const duplicate = server.channels.some(
        (other) =>
          other.id !== channelId &&
          other.name.toLowerCase() === newName.toLowerCase() &&
          other.categoryId === channel.categoryId,
      );
      if (duplicate)
        throw new ServerError('Ya existe un canal con ese nombre.');
    }
    const updated = {
      ...channel,
      name: newName,
      ...(normalized.topic !== undefined ? { topic: normalized.topic } : {}),
      version: channel.version + 1,
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            channels: item.channels.map((entry) =>
              entry.id === channelId ? updated : entry,
            ),
          }
        : item,
    );
    return updated;
  },
  /**
   * Mimic the optimistic placement contract so fixture screens cannot hide a
   * stale update behind an automatic retry.  A successful move replaces only
   * the selected channel and advances its version, leaving server order intact.
   */
  async moveChannel(serverId, channelId, categoryId, version) {
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    const channel = server?.channels.find((item) => item.id === channelId);
    if (!server || !channel)
      throw new ServerError('El canal ya no está disponible.');
    if (!server.canDeleteChannels)
      throw new ServerError('Ya no tenés permiso para mover canales acá.');
    if (channel.version !== version) {
      throw new ServerError(
        'El canal cambió. Actualizá la lista antes de moverlo de nuevo.',
      );
    }
    if (
      categoryId !== null &&
      !server.categories.some((category) => category.id === categoryId)
    ) {
      throw new ServerError('La categoría no está disponible.');
    }
    const sourceCategoryId = channel.categoryId ?? null;
    const destination = server.channels.filter(
      (item) => item.id !== channelId && inChannelGroup(item, categoryId),
    );
    const source = server.channels.filter(
      (item) => item.id !== channelId && inChannelGroup(item, sourceCategoryId),
    );
    const moved = {
      ...channel,
      ...(categoryId ? { categoryId } : { categoryId: undefined }),
      position:
        sourceCategoryId === categoryId ? channel.position : destination.length,
      version: channel.version + 1,
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            orderVersion:
              sourceCategoryId === categoryId
                ? item.orderVersion
                : advanceOrderVersion(item),
            channels:
              sourceCategoryId === categoryId
                ? item.channels.map((entry) =>
                    entry.id === channelId ? moved : entry,
                  )
                : replaceChannelGroups(item, [source, [...destination, moved]]),
          }
        : item,
    );
    return moved;
  },
  async reorderNavigation(serverId, input) {
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    if (!server.canDeleteChannels)
      throw new ServerError('Ya no tenés permiso para reordenar canales acá.');
    if (
      !isNavigationOrderVersion(input.orderVersion) ||
      input.orderVersion !== server.orderVersion
    ) {
      throw new ServerError(
        'El orden cambió en otro dispositivo. Actualizá la lista antes de intentar de nuevo.',
      );
    }
    if (!Number.isInteger(input.position) || input.position < 0) {
      throw new ServerError(
        'Esa posición ya no está disponible. Actualizá la lista.',
      );
    }

    let changed = false;
    let next = server;
    if (input.resourceType === 'category') {
      const category = server.categories.find(
        ({ id }) => id === input.resourceId,
      );
      if (!category)
        throw new ServerError('La categoría ya no está disponible.');
      if (input.position >= server.categories.length)
        throw new ServerError(
          'Esa posición ya no está disponible. Actualizá la lista.',
        );
      changed = category.position !== input.position;
      if (changed) {
        const categories = server.categories.filter(
          ({ id }) => id !== category.id,
        );
        categories.splice(input.position, 0, category);
        next = {
          ...server,
          orderVersion: advanceOrderVersion(server),
          categories: categories.map((item, position) => ({
            ...item,
            position,
          })),
        };
      }
    } else {
      const channel = server.channels.find(({ id }) => id === input.resourceId);
      if (!channel) throw new ServerError('El canal ya no está disponible.');
      if (
        input.categoryId !== null &&
        !server.categories.some(({ id }) => id === input.categoryId)
      ) {
        throw new ServerError('La categoría ya no está disponible.');
      }
      const sourceCategoryId = channel.categoryId ?? null;
      const source = server.channels.filter(
        (item) =>
          item.id !== channel.id && inChannelGroup(item, sourceCategoryId),
      );
      const destination =
        sourceCategoryId === input.categoryId
          ? source
          : server.channels.filter((item) =>
              inChannelGroup(item, input.categoryId),
            );
      const maximum = destination.length;
      if (input.position > maximum)
        throw new ServerError(
          'Esa posición ya no está disponible. Actualizá la lista.',
        );
      if (
        sourceCategoryId !== input.categoryId &&
        destination.some((item) => item.name === channel.name)
      ) {
        throw new ServerError(
          'Ya existe un canal con ese nombre en la categoría de destino.',
        );
      }
      changed =
        sourceCategoryId !== input.categoryId ||
        channel.position !== input.position;
      if (changed) {
        const moved = {
          ...channel,
          ...(input.categoryId
            ? { categoryId: input.categoryId }
            : { categoryId: undefined }),
          position: input.position,
          version:
            sourceCategoryId === input.categoryId
              ? channel.version
              : channel.version + 1,
        };
        destination.splice(input.position, 0, moved);
        next = {
          ...server,
          orderVersion: advanceOrderVersion(server),
          channels: replaceChannelGroups(server, [source, destination]),
        };
      }
    }
    if (changed) {
      servers = servers.map((item) => (item.id === serverId ? next : item));
    }
    return {
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      categoryId: input.resourceType === 'channel' ? input.categoryId : null,
      position: input.position,
      orderVersion: next.orderVersion,
    };
  },
  async deleteChannel(serverId, channelId, confirmName) {
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    const channel = server?.channels.find((item) => item.id === channelId);
    if (!server || !channel)
      throw new ServerError('El canal ya no está disponible.');
    if (!server.canDeleteChannels)
      throw new ServerError('Ya no tenés permiso para eliminar canales acá.');
    if (confirmName !== channel.name)
      throw new ServerError('El nombre del canal no coincide.');
    const remainingGroup = server.channels.filter(
      (item) =>
        item.id !== channel.id &&
        inChannelGroup(item, channel.categoryId ?? null),
    );
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            orderVersion: advanceOrderVersion(item),
            channels: replaceChannelGroups(
              {
                ...item,
                channels: item.channels.filter(
                  (entry) => entry.id !== channelId,
                ),
              },
              [remainingGroup],
            ),
          }
        : item,
    );
  },
};
