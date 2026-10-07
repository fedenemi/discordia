import { getSessionState, subscribeToSession } from '../auth/activeSession';
import {
  ServerError,
  normalizeChannelInput,
  normalizeUpdateChannelInput,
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

/** Ephemeral UI fixture; never uploads files or calls a backend. */
export const mockServersAdapter: ServersAdapter = {
  async list() {
    await waitForSession();
    return {
      servers: servers.map(({ id, name }) => ({ id, name })),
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
      canDeleteChannels: true,
      channels: [
        {
          id: `${id}-text`,
          name: 'general',
          kind: 'text' as const,
          version: 1,
        },
        {
          id: `${id}-voice`,
          name: 'general-voice',
          kind: 'voice' as const,
          version: 1,
        },
      ],
    };
    servers = [...servers, server];
    return server;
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
      version: 1,
      ...(normalized.topic ? { topic: normalized.topic } : {}),
      ...(normalized.categoryId ? { categoryId: normalized.categoryId } : {}),
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? { ...item, channels: [...item.channels, channel] }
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
    if (channel.version !== undefined && channel.version !== input.version)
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
      version: (channel.version ?? 0) + 1,
    };
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            channels: item.channels.map((ch) =>
              ch.id === channelId ? updated : ch,
            ),
          }
        : item,
    );
    return updated;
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
    servers = servers.map((item) =>
      item.id === serverId
        ? {
            ...item,
            channels: item.channels.filter((entry) => entry.id !== channelId),
          }
        : item,
    );
  },
  async listModeratableMembers() {
    await waitForSession();
    return { members: [], nextCursor: null };
  },
  async applyMemberMute() {
    throw new ServerError(
      'La moderación no está disponible en la demostración.',
    );
  },
  async revokeMemberMute() {
    throw new ServerError(
      'La moderación no está disponible en la demostración.',
    );
  },
};
