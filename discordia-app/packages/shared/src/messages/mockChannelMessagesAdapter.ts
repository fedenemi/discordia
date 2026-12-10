import { getSessionState } from '../auth/activeSession';
import {
  ChannelMessagesError,
  validateChannelMessage,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type ChannelMessagesListener,
} from './channelMessages';

const MOCK_AUTHOR_ID = '00000000-0000-4000-8000-000000000001';

async function delay(): Promise<void> {
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 80));
}

/** Creates isolated realtime fixture state for stories and focused UI tests. */
export function createMockChannelMessagesAdapter(): ChannelMessagesWithHistoryAdapter {
  const messages = new Map<string, readonly ChannelMessage[]>();
  const listeners = new Map<string, Set<ChannelMessagesListener>>();
  const idempotency = new Map<
    string,
    Readonly<{ destination: string; content: string; message: ChannelMessage }>
  >();
  let nextMessage = 0;

  return {
    async loadHistory(request) {
      const sessionUser = getSessionState().user;
      if (!sessionUser) {
        throw new ChannelMessagesError('La sesión terminó.', 'connection');
      }
      await delay();
      if (getSessionState().user !== sessionUser) {
        throw new ChannelMessagesError('La sesión terminó.', 'connection');
      }
      const channelKey = JSON.stringify([request.serverId, request.channelId]);
      const channelMessages = messages.get(channelKey) ?? [];
      const activeMessages = channelMessages.filter(
        (message) => !message.deletedAt,
      );
      const older =
        request.before === undefined
          ? activeMessages
          : activeMessages.filter(({ sequence }) => sequence < request.before!);
      const limit = Math.min(Math.max(request.limit ?? 50, 1), 100);
      const page = older.slice(-limit);
      return {
        messages: page,
        ...(older.length > page.length && page.length > 0
          ? { nextCursor: page[0].sequence }
          : {}),
      };
    },
    async connect(context, listener) {
      const channelKey = JSON.stringify([context.serverId, context.channelId]);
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
      const channelListeners = listeners.get(channelKey) ?? new Set();
      channelListeners.add(listener);
      listeners.set(channelKey, channelListeners);
      if (context.afterSequence !== undefined) {
        for (const message of messages.get(channelKey) ?? []) {
          if (message.sequence > context.afterSequence)
            listener.onMessage(message);
        }
      }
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

          const channelMessages = messages.get(channelKey) ?? [];
          const idempotencyKey = JSON.stringify([
            MOCK_AUTHOR_ID,
            command.clientMessageId,
          ]);
          const duplicate = idempotency.get(idempotencyKey);
          if (duplicate) {
            if (
              duplicate.destination !== channelKey ||
              duplicate.content !== command.content
            ) {
              throw new ChannelMessagesError(
                'El identificador ya se usó con otro destino o mensaje.',
                'validation',
              );
            }
            return duplicate.message;
          }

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
          messages.set(channelKey, [...channelMessages, created]);
          idempotency.set(idempotencyKey, {
            destination: channelKey,
            content: command.content,
            message: created,
          });
          for (const subscriber of channelListeners) {
            subscriber.onMessage(created);
          }
          return created;
        },
        async edit(command) {
          if (closed || getSessionState().user !== sessionUser)
            throw new ChannelMessagesError('', 'connection');
          if (
            command.channelId !== context.channelId ||
            validateChannelMessage(command.content)
          )
            throw new ChannelMessagesError('', 'validation');
          await delay();
          if (closed || getSessionState().user !== sessionUser)
            throw new ChannelMessagesError('', 'connection');
          const rows = messages.get(channelKey) ?? [];
          const previous = rows.find(
            (message) => message.id === command.messageId,
          );
          if (!previous?.own || previous.deletedAt)
            throw new ChannelMessagesError('', 'not_found');
          const edited = {
            ...previous,
            content: command.content,
            revision: (previous.revision ?? 0) + 1,
            editedAt: new Date().toISOString(),
          };
          messages.set(
            channelKey,
            rows.map((message) =>
              message.id === edited.id ? edited : message,
            ),
          );
          for (const subscriber of channelListeners)
            subscriber.onMessage(edited);
          return edited;
        },
        async delete(command) {
          if (closed || getSessionState().user !== sessionUser)
            throw new ChannelMessagesError('', 'connection');
          if (command.channelId !== context.channelId)
            throw new ChannelMessagesError('', 'validation');
          await delay();
          if (closed || getSessionState().user !== sessionUser)
            throw new ChannelMessagesError('', 'connection');
          const rows = messages.get(channelKey) ?? [];
          const previous = rows.find(
            (message) => message.id === command.messageId,
          );
          // Fixtures model author deletion only; real moderation belongs to Servers/Communications.
          if (!previous?.own) throw new ChannelMessagesError('', 'not_found');
          const deleted = previous.deletedAt
            ? previous
            : {
                ...previous,
                content: null,
                deletedAt: new Date().toISOString(),
                revision: (previous.revision ?? 0) + 1,
              };
          messages.set(
            channelKey,
            rows.map((message) =>
              message.id === deleted.id ? deleted : message,
            ),
          );
          for (const subscriber of channelListeners)
            subscriber.onMessage(deleted);
          return deleted;
        },
        close() {
          if (closed) return;
          closed = true;
          channelListeners.delete(listener);
          if (channelListeners.size === 0) {
            listeners.delete(channelKey);
          }
          listener.onStatus('closed');
        },
      };
    },
  };
}

export const mockChannelMessagesAdapter = createMockChannelMessagesAdapter();
