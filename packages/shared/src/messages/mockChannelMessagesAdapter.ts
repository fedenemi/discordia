import { getSessionState } from '../auth/activeSession';
import {
  ChannelMessagesError,
  validateChannelMessage,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
} from './channelMessages';

const MOCK_AUTHOR_ID = '00000000-0000-4000-8000-000000000001';

async function delay(): Promise<void> {
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 80));
}

/** Creates isolated realtime fixture state for stories and focused UI tests. */
export function createMockChannelMessagesAdapter(): ChannelMessagesAdapter {
  const messages = new Map<string, readonly ChannelMessage[]>();
  const listeners = new Map<string, Set<ChannelMessagesListener>>();
  let nextMessage = 0;

  return {
    async connect(context, listener) {
      const sessionUser = getSessionState().user;
      listener.onStatus('connecting');
      await delay();
      if (!sessionUser || getSessionState().user !== sessionUser) {
        throw new ChannelMessagesError(
          'La sesión terminó. Volvé a iniciar sesión.',
          'connection',
        );
      }

      let closed = false;
      const channelListeners = listeners.get(context.channelId) ?? new Set();
      channelListeners.add(listener);
      listeners.set(context.channelId, channelListeners);
      listener.onStatus('connected');

      return {
        async send(command) {
          if (closed || getSessionState().user !== sessionUser) {
            throw new ChannelMessagesError(
              'La conexión se cerró. Volvé a intentarlo.',
              'connection',
            );
          }
          if (
            command.serverId !== context.serverId ||
            command.channelId !== context.channelId
          ) {
            throw new ChannelMessagesError(
              'El canal seleccionado cambió. Volvé a abrirlo.',
              'validation',
            );
          }
          const invalid = validateChannelMessage(command.content);
          if (invalid) {
            throw new ChannelMessagesError(invalid, 'validation');
          }

          await delay();
          if (closed || getSessionState().user !== sessionUser) {
            throw new ChannelMessagesError(
              'La conexión se cerró. Volvé a intentarlo.',
              'connection',
            );
          }

          const channelMessages = messages.get(context.channelId) ?? [];
          const duplicate = channelMessages.find(
            ({ clientMessageId }) =>
              clientMessageId === command.clientMessageId,
          );
          if (duplicate) return duplicate;

          const created: ChannelMessage = {
            id: `demo-message-${++nextMessage}`,
            serverId: context.serverId,
            channelId: context.channelId,
            authorId: MOCK_AUTHOR_ID,
            clientMessageId: command.clientMessageId,
            sequence: channelMessages.length + 1,
            content: command.content,
            createdAt: new Date().toISOString(),
            own: true,
          };
          messages.set(context.channelId, [...channelMessages, created]);
          for (const subscriber of channelListeners) {
            subscriber.onMessage(created);
          }
          return created;
        },
        close() {
          if (closed) return;
          closed = true;
          channelListeners.delete(listener);
          if (channelListeners.size === 0) {
            listeners.delete(context.channelId);
          }
          listener.onStatus('closed');
        },
      };
    },
  };
}

export const mockChannelMessagesAdapter = createMockChannelMessagesAdapter();
