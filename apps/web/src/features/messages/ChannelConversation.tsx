import { useLayoutEffect, useRef } from 'react';
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  useChannelMessages,
  type ChannelMessagesAdapter,
} from '@discordia/shared';
import './messages.css';

type Props = Readonly<{
  serverName: string;
  serverId: string;
  channelName: string;
  channelId: string;
  adapter: ChannelMessagesAdapter;
  back: () => void;
}>;

const statusText = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  error: 'Sin conexión',
  closed: 'Desconectado',
} as const;

/** Keep viewport movement local to presentation; history order stays in the shared hook.
 * Prepending history preserves the reading offset, while new messages follow the bottom
 * only if the reader was already there. Resizing the pane follows the same rule.
 */
function useMessageViewport(firstId?: string, lastId?: string) {
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const previous = useRef({ firstId, height: 0 });
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    if (previous.current.firstId && firstId !== previous.current.firstId) {
      element.scrollTop += element.scrollHeight - previous.current.height;
    } else if (pinned.current) {
      element.scrollTop = element.scrollHeight;
    }
    previous.current = { firstId, height: element.scrollHeight };
  }, [firstId, lastId]);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const element = list.current;
    if (!element) return;
    pinned.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    previous.current.height = element.scrollHeight;
  };
  return { list, onScroll };
}

export function ChannelConversation({
  serverName,
  serverId,
  channelName,
  channelId,
  adapter,
  back,
}: Props) {
  const conversation = useChannelMessages(serverId, channelId, adapter);
  const viewport = useMessageViewport(
    conversation.messages[0]?.id,
    conversation.messages.at(-1)?.id,
  );
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${Math.min(112, input.current.scrollHeight)}px`;
  }, [conversation.draft]);
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <section className="messages-view">
      <header className="messages-heading">
        <button
          className="messages-back"
          onClick={back}
          aria-label={`Volver a ${serverName}`}
          title={serverName}
        >
          ←
        </button>
        <div className="messages-heading-copy">
          <h1># {channelName}</h1>
          <p>{serverName}</p>
        </div>
        <span
          className={`messages-status messages-status--${conversation.status}`}
          role="status"
        >
          {statusText[conversation.status]}
        </span>
      </header>

      {(conversation.error ||
        conversation.historyError ||
        conversation.recoveredMessages > 0) && (
        <div className="messages-feedback">
          {conversation.error && (
            <div className="servers-error messages-error" role="alert">
              <p>{conversation.error}</p>
              {conversation.status === 'error' && (
                <button onClick={conversation.retry}>
                  Reintentar conexión
                </button>
              )}
            </div>
          )}

          {conversation.recoveredMessages > 0 && (
            <p className="messages-recovered" role="status">
              {conversation.recoveredMessages === 1
                ? 'Recuperamos 1 mensaje enviado mientras estabas desconectado.'
                : `Recuperamos ${conversation.recoveredMessages} mensajes enviados mientras estabas desconectado.`}
            </p>
          )}

          {conversation.historyError && (
            <div className="servers-error messages-error" role="alert">
              <p>{conversation.historyError}</p>
              <button onClick={conversation.retry}>Reintentar historial</button>
            </div>
          )}
        </div>
      )}
      <div
        className="messages-scroll"
        ref={viewport.list}
        onScroll={viewport.onScroll}
        tabIndex={0}
        aria-label="Historial de mensajes"
      >
        <div
          className="messages-list"
          aria-label={`Mensajes de ${channelName}`}
        >
          {conversation.hasPrevious && (
            <button
              className="messages-load-previous"
              disabled={conversation.loadingHistory}
              onClick={() => void conversation.loadPrevious()}
            >
              {conversation.loadingHistory
                ? 'Cargando mensajes anteriores…'
                : 'Cargar mensajes anteriores'}
            </button>
          )}
          {conversation.loadingHistory && conversation.messages.length === 0 ? (
            <p className="messages-history-status" role="status">
              Cargando historial…
            </p>
          ) : conversation.messages.length === 0 &&
            !conversation.historyError ? (
            <div className="messages-empty">
              <span aria-hidden="true">#</span>
              <h2>Este canal recién empieza</h2>
              <p>Mandá el primer mensaje y abrí la conversación.</p>
            </div>
          ) : (
            conversation.messages.map((message) => (
              <article
                className={message.own ? 'message message--own' : 'message'}
                key={message.id}
              >
                <div className="message-avatar" aria-hidden="true">
                  {message.own ? 'VO' : 'MI'}
                </div>
                <div>
                  <strong>{message.own ? 'Vos' : 'Miembro'}</strong>
                  <p>{message.content}</p>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
      <form
        className="message-composer"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void conversation.send();
        }}
      >
        <label className="visually-hidden" htmlFor="channel-message">
          Mensaje para #{channelName}
        </label>
        <div className="message-composer-row">
          <textarea
            ref={input}
            id="channel-message"
            rows={1}
            placeholder={`Escribí en #${channelName}`}
            value={conversation.draft}
            disabled={conversation.sending}
            aria-invalid={Boolean(conversation.draftError)}
            aria-describedby="channel-message-error channel-message-count"
            onChange={(event) => conversation.setDraft(event.target.value)}
          />
          <button
            type="submit"
            aria-label={conversation.sending ? 'Enviando…' : 'Enviar mensaje'}
            title="Enviar mensaje"
            className="servers-primary message-send"
            disabled={
              conversation.sending || conversation.status !== 'connected'
            }
          >
            <span aria-hidden="true">{conversation.sending ? '…' : '↑'}</span>
          </button>
        </div>
        <div className="message-composer-footer">
          <div>
            <p
              id="channel-message-error"
              className="servers-field-error"
              role="alert"
            >
              {conversation.draftError}
            </p>
            <span
              id="channel-message-count"
              className={
                remaining < 0
                  ? 'message-count message-count--over'
                  : 'message-count'
              }
            >
              {Math.max(0, remaining)} caracteres disponibles
            </span>
          </div>
        </div>
      </form>
    </section>
  );
}
