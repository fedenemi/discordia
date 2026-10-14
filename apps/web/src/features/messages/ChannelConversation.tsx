import { MessageEditor } from './MessageEditor';
import { MessageActions } from './MessageActions';
import { DeleteMessageConfirmation } from './DeleteMessageConfirmation';
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  useChannelMessages,
  type ChannelMessagesWithHistoryAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { useViewedReadProgress } from './useViewedReadProgress';
import './messages.css';

type Props = Readonly<{
  serverName: string;
  serverId: string;
  channelName: string;
  channelId: string;
  adapter: ChannelMessagesWithHistoryAdapter;
  unreadAdapter?: UnreadAdapter;
  canManageMessages?: boolean;
  refreshNavigation?: () => void;
  back: () => void;
}>;

const statusText = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  error: 'Sin conexión',
  closed: 'Desconectado',
} as const;

export function ChannelConversation({
  serverName,
  serverId,
  channelName,
  channelId,
  adapter,
  unreadAdapter,
  canManageMessages = false,
  refreshNavigation,
  back,
}: Props) {
  const conversation = useChannelMessages(
    serverId,
    channelId,
    adapter,
    undefined,
    { canManageMessages, refreshNavigation },
  );
  const viewed = useViewedReadProgress({
    serverId,
    channelId,
    messages: conversation.messages,
    contiguousSequence: conversation.contiguousSequence,
    adapter: unreadAdapter,
  });
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <section
      className="messages-view"
      data-server-id={serverId}
      data-channel-id={channelId}
    >
      <button className="servers-back" onClick={back}>
        ← {serverName}
      </button>
      <header className="messages-heading">
        <div>
          <p className="servers-eyebrow">CANAL DE TEXTO</p>
          <h1># {channelName}</h1>
          <p>Conversá con las personas de {serverName}.</p>
        </div>
        <span
          className={`messages-status messages-status--${conversation.status}`}
          role="status"
        >
          {statusText[conversation.status]}
        </span>
      </header>

      {conversation.error && (
        <div className="servers-error messages-error" role="alert">
          <p>{conversation.error}</p>
          {(conversation.status === 'error' ||
            conversation.status === 'closed' ||
            conversation.forbidden) && (
            <button type="button" onClick={conversation.retry}>
              Reintentar conexión
            </button>
          )}
        </div>
      )}

      {conversation.historyError && (
        <div className="servers-error messages-error" role="alert">
          <p>{conversation.historyError}</p>
          <button type="button" onClick={conversation.retryHistory}>
            Reintentar historial
          </button>
        </div>
      )}

      {viewed.error && (
        <div className="servers-error messages-error" role="alert">
          <p>No pudimos marcar este canal como leído. {viewed.error}</p>
          <button type="button" onClick={viewed.retry}>
            Reintentar lectura
          </button>
        </div>
      )}

      <div
        ref={viewed.listRef}
        className="messages-list"
        aria-label={`Mensajes de ${channelName}`}
      >
        {conversation.hasPrevious && (
          <button
            type="button"
            className="messages-load-previous"
            disabled={
              conversation.loadingHistory || conversation.status !== 'connected'
            }
            onClick={() => void conversation.loadPrevious()}
          >
            {conversation.loadingHistory
              ? 'Cargando mensajes anteriores…'
              : 'Cargar mensajes anteriores'}
          </button>
        )}
        {!conversation.historyReady && conversation.messages.length === 0 ? (
          conversation.loadingHistory ? (
            <p className="messages-history-status" role="status">
              Cargando historial…
            </p>
          ) : null
        ) : conversation.messages.length === 0 ? (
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
              data-sequence={message.sequence}
              tabIndex={-1}
            >
              <div className="message-avatar" aria-hidden="true">
                {message.own ? 'VO' : 'MI'}
              </div>
              <div className="message-body">
                <strong>{message.own ? 'Vos' : 'Miembro'}</strong>
                {conversation.editing?.messageId === message.id ? (
                  <MessageEditor conversation={conversation} />
                ) : (
                  <p>{message.content}</p>
                )}
                {message.editedAt && (
                  <span className="message-edited">editado</span>
                )}
              </div>
              <MessageActions message={message} conversation={conversation} />
            </article>
          ))
        )}
      </div>

      {(conversation.messageFeedback || conversation.editFeedback) && (
        <p role="status">
          {conversation.messageFeedback || conversation.editFeedback}
        </p>
      )}
      {conversation.deleting && (
        <DeleteMessageConfirmation conversation={conversation} />
      )}
      <form
        className="message-composer"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void conversation.send();
        }}
      >
        <label htmlFor="channel-message">Mensaje para #{channelName}</label>
        <textarea
          id="channel-message"
          rows={3}
          placeholder={`Escribí en #${channelName}`}
          value={conversation.draft}
          disabled={
            conversation.sending ||
            conversation.editing?.saving ||
            conversation.deleting?.pending
          }
          aria-invalid={Boolean(conversation.draftError)}
          aria-describedby="channel-message-error channel-message-count"
          onChange={(event) => conversation.setDraft(event.target.value)}
        />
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
          <button
            type="submit"
            className="servers-primary"
            disabled={
              conversation.sending ||
              conversation.editing?.saving ||
              conversation.deleting?.pending ||
              conversation.status !== 'connected'
            }
          >
            {conversation.sending ? 'Enviando…' : 'Enviar mensaje'}
          </button>
        </div>
      </form>
    </section>
  );
}
