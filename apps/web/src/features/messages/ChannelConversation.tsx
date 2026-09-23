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

export function ChannelConversation({
  serverName,
  serverId,
  channelName,
  channelId,
  adapter,
  back,
}: Props) {
  const conversation = useChannelMessages(serverId, channelId, adapter);
  const remaining = CHANNEL_MESSAGE_MAX_LENGTH - [...conversation.draft].length;

  return (
    <section className="messages-view">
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
          {conversation.status === 'error' && (
            <button onClick={conversation.retry}>Reintentar conexión</button>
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

      <div className="messages-list" aria-label={`Mensajes de ${channelName}`}>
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
        ) : conversation.messages.length === 0 && !conversation.historyError ? (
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
          disabled={conversation.sending}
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
              conversation.sending || conversation.status !== 'connected'
            }
          >
            {conversation.sending ? 'Enviando…' : 'Enviar mensaje'}
          </button>
        </div>
      </form>
    </section>
  );
}
