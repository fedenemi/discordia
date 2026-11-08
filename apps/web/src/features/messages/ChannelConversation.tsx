import { DirectMessageAction } from '../directMessages/DirectSession';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MessageEditor } from './MessageEditor';
import { MessageReactions } from './MessageReactions';
import { MessageAvatar } from './MessageAvatar';
import { EditingMessageNotice } from './EditingMessageNotice';
import { MessageActions, restoreMessageFocus } from './MessageActions';
import { MessageReportDialog } from './MessageReportDialog';
import { DeleteMessageConfirmation } from './DeleteMessageConfirmation';
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  useChannelMessages,
  useChannelAuthorNames,
  useChannelAuthorSummaries,
  refreshProfileSummaries,
  useOptionalUserBlocks,
  useModerationReportSubmission,
  type ChannelMessagesWithHistoryAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  type UnreadAdapter,
  type ModerationAdapter,
} from '@discordia/shared';
import { useViewedReadProgress } from './useViewedReadProgress';
import './messages.css';
import {
  UserBlockDialog,
  type UserBlockTarget,
} from '../userBlocks/UserBlockDialog';

type Props = Readonly<{
  headerAction?: ReactNode;
  serverName: string;
  serverId: string;
  channelName: string;
  channelTopic?: string;
  channelId: string;
  adapter: ChannelMessagesWithHistoryAdapter;
  ownAvatarUrl?: string | null;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  unreadAdapter?: UnreadAdapter;
  moderationAdapter?: ModerationAdapter;
  canManageMessages?: boolean;
  refreshNavigation?: () => void;
  back?: () => void;
}>;

const statusText = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  error: 'Sin conexión',
  closed: 'Desconectado',
} as const;

export function ChannelConversation({
  headerAction,
  serverName,
  serverId,
  channelName,
  channelTopic,
  channelId,
  adapter,
  ownAvatarUrl,
  profileNamesReader,
  profileSummariesReader,
  unreadAdapter,
  moderationAdapter,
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
  const previouslyConnected = useRef(false);
  useEffect(() => {
    if (conversation.status !== 'connected') return;
    if (previouslyConnected.current) refreshProfileSummaries();
    previouslyConnected.current = true;
  }, [conversation.status]);
  const viewed = useViewedReadProgress({
    serverId,
    channelId,
    messages: conversation.messages,
    contiguousSequence: conversation.contiguousSequence,
    adapter: unreadAdapter,
  });
  const authorNames = useChannelAuthorNames(
    serverId,
    channelId,
    conversation.messages,
    profileSummariesReader ? undefined : profileNamesReader,
  );
  const authorProfiles = useChannelAuthorSummaries(
    serverId,
    channelId,
    conversation.messages,
    profileSummariesReader,
  );
  const ownFallback = profileSummariesReader ? null : ownAvatarUrl;
  const userBlocks = useOptionalUserBlocks();
  const [blockTarget, setBlockTarget] = useState<
    (UserBlockTarget & { messageId: string; sequence: number }) | null
  >(null);
  const [contactNotice, setContactNotice] = useState('');
  const report = useModerationReportSubmission(
    serverId,
    moderationAdapter,
    createReportRequestId,
    refreshNavigation,
  );
  const reportFocus = useRef<{
    messageId: string;
    sequence: number;
    action: 'report-message' | 'report-user';
  } | null>(null);
  const overLimit = [...conversation.draft].length > CHANNEL_MESSAGE_MAX_LENGTH;
  const composer = useRef<HTMLInputElement>(null);

  return (
    <section
      className="messages-view"
      data-server-id={serverId}
      data-channel-id={channelId}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          conversation.editing
        ) {
          event.preventDefault();
          conversation.cancelEdit();
        }
      }}
    >
      <header className="messages-heading">
        {headerAction}
        {back && (
          <button className="servers-back" onClick={back}>
            ← {serverName}
          </button>
        )}
        <div>
          <h1># {channelName}</h1>
          {channelTopic && <p className="channel-topic">{channelTopic}</p>}
        </div>
        <span
          className={`messages-status messages-status--${conversation.status}`}
          role="status"
        >
          {statusText[conversation.status]}
        </span>
      </header>

      <div className="messages-feedback">
        {conversation.reactionOperation?.error && (
          <div role="alert" className="servers-error messages-error">
            <p>{conversation.reactionOperation.error}</p>
            {!conversation.reactionOperation.recovering && (
              <button
                type="button"
                onClick={() => void conversation.retryReaction()}
              >
                Reintentar reacción
              </button>
            )}
          </div>
        )}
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
      </div>

      <div className="messages-scroll-area">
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
                conversation.loadingHistory ||
                conversation.status !== 'connected'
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
            conversation.messages.map((message, index) => {
              const continuation =
                conversation.messages[index - 1]?.authorId === message.authorId;
              const authorName = message.own
                ? 'Vos'
                : (authorProfiles.get(message.authorId)?.displayName ??
                  authorNames.get(message.authorId) ??
                  'Miembro');
              return (
                <article
                  className={`message${message.own ? ' message--own' : ''}${continuation ? ' message--continuation' : ''}${conversation.editing?.messageId === message.id ? ' message--editing' : ''}`}
                  id={`message-${message.id}`}
                  key={message.id}
                  data-sequence={message.sequence}
                  data-group-end={
                    conversation.messages[index + 1]?.authorId !==
                    message.authorId
                  }
                  tabIndex={-1}
                >
                  {!continuation && (
                    <MessageAvatar
                      src={
                        authorProfiles.get(message.authorId)?.avatarUrl ??
                        (message.own ? ownFallback : null)
                      }
                    />
                  )}
                  <div className="message-body">
                    <strong
                      className={continuation ? 'visually-hidden' : undefined}
                    >
                      {authorName}
                    </strong>
                    {!message.own && !continuation && (
                      <DirectMessageAction
                        label="Mensaje directo"
                        recipient={{
                          userId: message.authorId,
                          name: authorName,
                          avatarUrl: authorProfiles.get(message.authorId)
                            ?.avatarUrl,
                        }}
                      />
                    )}
                    {conversation.editing?.messageId === message.id ? (
                      <MessageEditor conversation={conversation} />
                    ) : (
                      <p>{message.content}</p>
                    )}
                    <MessageReactions
                      message={message}
                      conversation={conversation}
                    />
                    {message.editedAt && (
                      <span className="message-edited">editado</span>
                    )}
                  </div>
                  {!conversation.editing && (
                    <MessageActions
                      message={message}
                      conversation={conversation}
                      manageContact={
                        userBlocks && !message.own
                          ? () => {
                              setContactNotice('');
                              setBlockTarget({
                                userId: message.authorId,
                                name: authorName,
                                messageId: message.id,
                                sequence: message.sequence,
                              });
                            }
                          : undefined
                      }
                      reportPending={Boolean(report.selected)}
                      reportMessage={
                        report.available && !message.own
                          ? () => {
                              reportFocus.current = {
                                messageId: message.id,
                                sequence: message.sequence,
                                action: 'report-message',
                              };
                              report.select(
                                {
                                  type: 'message',
                                  channelId,
                                  messageId: message.id,
                                },
                                `el mensaje de ${authorName}`,
                              );
                            }
                          : undefined
                      }
                      reportUser={
                        report.available && !message.own
                          ? () => {
                              reportFocus.current = {
                                messageId: message.id,
                                sequence: message.sequence,
                                action: 'report-user',
                              };
                              report.select(
                                { type: 'user', userId: message.authorId },
                                `al usuario ${authorName}`,
                              );
                            }
                          : undefined
                      }
                    />
                  )}
                </article>
              );
            })
          )}
        </div>
        <EditingMessageNotice
          listRef={viewed.listRef}
          messageId={conversation.editing?.messageId}
          messageCount={conversation.messages.length}
        />
      </div>

      {(conversation.messageFeedback || conversation.editFeedback) && (
        <p role="status">
          {conversation.messageFeedback || conversation.editFeedback}
        </p>
      )}
      {contactNotice && <p role="status">{contactNotice}</p>}
      {report.notice && <p role="status">{report.notice}</p>}
      {conversation.deleting && (
        <DeleteMessageConfirmation conversation={conversation} />
      )}
      {blockTarget && userBlocks && (
        <UserBlockDialog
          target={blockTarget}
          close={() => setBlockTarget(null)}
          restoreFocus={() =>
            restoreMessageFocus(
              blockTarget.messageId,
              blockTarget.sequence,
              'contact',
            )
          }
          changed={(blocked) => {
            setContactNotice(
              blocked
                ? `Bloqueaste a ${blockTarget.name}. No podrá iniciar contacto privado; los canales del servidor no cambian.`
                : `Desbloqueaste a ${blockTarget.name}. Puede volver a iniciar contacto privado.`,
            );
          }}
        />
      )}
      {report.selected && (
        <MessageReportDialog
          state={report}
          restoreFocus={() => {
            const target = reportFocus.current;
            if (target)
              restoreMessageFocus(
                target.messageId,
                target.sequence,
                target.action,
              );
            reportFocus.current = null;
          }}
        />
      )}
      <form
        className="message-composer"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          composer.current?.focus({ preventScroll: true });
          void conversation.send();
        }}
      >
        <label className="visually-hidden" htmlFor="channel-message">
          Mensaje para #{channelName}
        </label>
        <div className="message-input-bar">
          <input
            ref={composer}
            type="text"
            id="channel-message"
            placeholder={`Escribí en #${channelName}`}
            value={conversation.draft}
            readOnly={conversation.sending}
            aria-busy={conversation.sending}
            disabled={
              conversation.editing?.saving || conversation.deleting?.pending
            }
            aria-invalid={overLimit || Boolean(conversation.draftError)}
            aria-describedby="channel-message-error"
            onChange={(event) => conversation.setDraft(event.target.value)}
          />
          <button
            type="submit"
            className="message-send"
            aria-label={
              conversation.sending ? 'Enviando mensaje' : 'Enviar mensaje'
            }
            title="Enviar mensaje"
            aria-busy={conversation.sending}
            disabled={
              !conversation.draft.trim() ||
              overLimit ||
              conversation.sending ||
              conversation.editing?.saving ||
              conversation.deleting?.pending ||
              conversation.status !== 'connected'
            }
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m22 2-7 20-4-9-9-4 20-7Z" />
              <path d="M22 2 11 13" />
            </svg>
          </button>
        </div>
        <p
          id="channel-message-error"
          className={
            conversation.draftError
              ? 'servers-field-error message-composer-error'
              : 'visually-hidden'
          }
          role="alert"
        >
          {conversation.draftError ||
            (overLimit
              ? `El mensaje no puede superar los ${CHANNEL_MESSAGE_MAX_LENGTH} caracteres.`
              : '')}
        </p>
      </form>
    </section>
  );
}

const createReportRequestId = () => globalThis.crypto.randomUUID();
