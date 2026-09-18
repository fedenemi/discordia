import { getSessionState, subscribeToSession } from '../auth/activeSession';
import {
  ServerError,
  validateChannelName,
  validateServerName,
  type CreateChannelInput,
  type ServerDetail,
  type ServersAdapter,
} from './servers';

let servers: readonly ServerDetail[] = [];
let owner = getSessionState().user;
let generation = 0;
let nextId = 0;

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
    return servers.map(({ id, name }) => ({ id, name }));
  },
  async open(id) {
    await waitForSession();
    const server = servers.find((item) => item.id === id);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    return server;
  },
  async create(name) {
    const error = validateServerName(name);
    if (error) throw new ServerError(error);
    await waitForSession();
    const id = `demo-server-${++nextId}`;
    const server: ServerDetail = {
      id,
      name: name.trim(),
      canCreateChannels: true,
      channels: [
        { id: `${id}-text`, name: 'general', kind: 'text' },
        { id: `${id}-voice`, name: 'general', kind: 'voice' },
      ],
    };
    servers = [...servers, server];
    return server;
  },
  async createChannel(serverId, input: CreateChannelInput) {
    const error = validateChannelName(input.name);
    if (error) throw new ServerError(error);
    await waitForSession();
    const server = servers.find((item) => item.id === serverId);
    if (!server) throw new ServerError('Este servidor no está disponible.');
    if (!server.canCreateChannels) {
      throw new ServerError('No tenés permisos para crear canales.');
    }
    const name = input.name.trim().toLocaleLowerCase('es-AR');
    if (server.channels.some((channel) => channel.name === name)) {
      throw new ServerError('Ya existe un canal con ese nombre.');
    }
    const channel = {
      id: `${serverId}-channel-${++nextId}`,
      name,
      kind: input.kind,
    } as const;
    servers = servers.map((item) =>
      item.id === serverId
        ? { ...item, channels: [...item.channels, channel] }
        : item,
    );
    return channel;
  },
};
