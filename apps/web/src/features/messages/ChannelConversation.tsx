import { PublicProfileTrigger } from '../profile/ConnectedPublicProfile';
import { loadWebConfig } from '../../core/config';
import {
  AttachmentDraftPreview,
  AttachmentPicker,
  MessageAttachments,
} from '../messages/Attachments';
import { DirectMessageAction } from '../directMessages/DirectSession';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MessageEditor } from './MessageEditor';
import { MessageReactions } from './MessageReactions';
import { MessageAvatar } from './MessageAvatar';
import { EditingMessageNotice } from './EditingMessageNotice';
import { MessageActions, restoreMessageFocus } from './MessageActions';
import { MessageReportDialog } from './MessageReportDialog';
import { DeleteMessageConfirmation } from './DeleteMessageConfirmation';
import {
  useAttachmentDraft,
  CHANNEL_MESSAGE_MAX_LENGTH,
  customEmojiLookup,
  detectMentionTrigger,
  insertCustomEmojiToken,
  useCustomEmojis,
  type CustomEmoji,
  type CustomEmojisAdapter,
  messageMentionSegments,
  refreshProfileSummaries,
  useChannelAuthorNames,
  useChannelAuthorSummaries,
  useChannelMessages,
  useMessageMentionNames,
  useOptionalUserBlocks,
  useModerationReportSubmission,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type MentionOption,
  type MentionOptionsReader,
  type MentionTarget,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  type UnreadAdapter,
  type ModerationAdapter,
} from '@discordia/shared';
import { getWebMentionOptionsReader } from '../../core/webMentionOptionsReader';
import { MentionSelector, type MentionSelectorHandle } from './MentionSelector';
import { useViewedReadProgress } from './useViewedReadProgress';
import {
  ComposerEmojiPicker,
  CustomEmojiCatalogContext,
  EmojiText,
} from './CustomEmojis';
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
  mentionOptionsReader?: MentionOptionsReader;
  roles?: readonly MentionOption[];
  unreadAdapter?: UnreadAdapter;
  moderationAdapter?: ModerationAdapter;
  customEmojisAdapter?: CustomEmojisAdapter;
  canManageMessages?: boolean;
  refreshNavigation?: () => void;
  /** Waits before each automatic reconnection; defaults to the shared schedule. */
  reconnectDelaysMs?: readonly number[];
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
  mentionOptionsReader,
  roles,
  unreadAdapter,
  moderationAdapter,
  customEmojisAdapter,
  canManageMessages = false,
  refreshNavigation,
  reconnectDelaysMs,
  back,
}: Props) {
  const conversation = useChannelMessages(
    serverId,
    channelId,
    adapter,
    undefined,
    { canManageMessages, refreshNavigation, reconnectDelaysMs },
  );
  const attachments = useAttachmentDraft(
    channelId,
    { channel_id: channelId },
    () => loadWebConfig().apiBaseUrl,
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
  const mentionNames = useMessageMentionNames(
    serverId,
    channelId,
    conversation.messages,
    profileNamesReader,
    roles,
    profileSummariesReader,
  );
  const effectiveMentionReader =
    mentionOptionsReader ?? getWebMentionOptionsReader();
  const customEmojis = useCustomEmojis(serverId, customEmojisAdapter);
  const emojiCatalog = useMemo(
    () => customEmojiLookup(customEmojis.catalog?.emojis),
    [customEmojis.catalog],
  );

  const [cursor, setCursor] = useState(conversation.draft.length);
  const [dismissedTriggerStart, setDismissedTriggerStart] = useState<
    number | null
  >(null);
  const trigger = detectMentionTrigger(conversation.draft, cursor);
  const selectorOpen =
    trigger !== null && trigger.start !== dismissedTriggerStart;
  const selectorRef = useRef<MentionSelectorHandle>(null);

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

  const handleMentionSelect = (target: MentionTarget, label: string) => {
    if (!trigger) return;
    conversation.mentionComposer.select(
      target,
      label,
      trigger.start,
      trigger.end,
    );
    setDismissedTriggerStart(null);
    requestAnimationFrame(() => {
      if (composer.current) {
        composer.current.focus();
        const visible =
          target.kind === 'everyone'
            ? '@everyone'
            : `@${label || target.targetId}`;
        const newPos = trigger.start + visible.length;
        setCursor(newPos);
        composer.current.setSelectionRange(newPos, newPos);
      }
    });
  };

  const insertEmoji = (emoji: CustomEmoji) => {
    const input = composer.current;
    const start = input?.selectionStart ?? conversation.draft.length;
    const next = insertCustomEmojiToken(
      conversation.draft,
      start,
      input?.selectionEnd ?? start,
      emoji,
    );
    conversation.setDraft(next.text, next.cursor);
    setCursor(next.cursor);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(next.cursor, next.cursor);
    });
  };

  return (
    <CustomEmojiCatalogContext.Provider value={emojiCatalog}>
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
            {conversation.reconnecting
              ? 'Reconectando…'
              : statusText[conversation.status]}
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
                  Reintentar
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
            {!conversation.historyReady &&
            conversation.messages.length === 0 ? (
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
                  conversation.messages[index - 1]?.authorId ===
                  message.authorId;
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
                      <PublicProfileTrigger
                        userId={message.authorId}
                        label={`Ver perfil de ${authorName}`}
                      >
                        <MessageAvatar
                          src={
                            authorProfiles.get(message.authorId)?.avatarUrl ??
                            (message.own ? ownFallback : null)
                          }
                        />
                      </PublicProfileTrigger>
                    )}
                    <div className="message-body">
                      <strong
                        className={continuation ? 'visually-hidden' : undefined}
                      >
                        {continuation ? (
                          authorName
                        ) : (
                          <PublicProfileTrigger
                            userId={message.authorId}
                            label={`Ver perfil de ${authorName}`}
                          >
                            {authorName}
                          </PublicProfileTrigger>
                        )}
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
                        <MessageContent
                          message={message}
                          mentionNames={mentionNames}
                        />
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
            void (attachments.files.length
              ? attachments.send(
                  conversation.mentionComposer.serialized,
                  conversation.sendAttachments,
                )
              : conversation.send());
          }}
        >
          <label className="visually-hidden" htmlFor="channel-message">
            Mensaje para #{channelName}
          </label>
          <AttachmentDraftPreview draft={attachments} />
          <div className="message-input-bar">
            <AttachmentPicker
              draft={attachments}
              disabled={conversation.sending}
            />
            {selectorOpen && (
              <MentionSelector
                ref={selectorRef}
                serverId={serverId}
                channelId={channelId}
                query={trigger.query}
                reader={effectiveMentionReader}
                profileNamesReader={profileNamesReader}
                profileSummariesReader={profileSummariesReader}
                roles={roles}
                onSelect={handleMentionSelect}
                onClose={() => {
                  if (trigger) setDismissedTriggerStart(trigger.start);
                  composer.current?.focus();
                }}
              />
            )}
            <input
              ref={composer}
              type="text"
              id="channel-message"
              role={selectorOpen ? 'combobox' : undefined}
              aria-autocomplete={selectorOpen ? 'list' : undefined}
              aria-expanded={selectorOpen}
              aria-haspopup={selectorOpen ? 'listbox' : undefined}
              aria-controls={selectorOpen ? 'mention-options-list' : undefined}
              aria-activedescendant={
                selectorOpen ? selectorRef.current?.activeId : undefined
              }
              placeholder={`Escribí en #${channelName}`}
              value={conversation.draft}
              readOnly={
                conversation.sending || attachments.busy || attachments.locked
              }
              aria-busy={conversation.sending}
              disabled={
                conversation.editing?.saving || conversation.deleting?.pending
              }
              aria-invalid={overLimit || Boolean(conversation.draftError)}
              aria-describedby="channel-message-error"
              onSelect={(event) => {
                const pos =
                  event.currentTarget.selectionStart ??
                  event.currentTarget.value.length;
                setCursor(pos);
                if (dismissedTriggerStart !== null) {
                  const nextTrigger = detectMentionTrigger(
                    conversation.draft,
                    pos,
                  );
                  if (
                    !nextTrigger ||
                    nextTrigger.start !== dismissedTriggerStart
                  ) {
                    setDismissedTriggerStart(null);
                  }
                }
              }}
              onKeyDown={(event) => {
                if (selectorOpen) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    selectorRef.current?.moveDown();
                    return;
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    selectorRef.current?.moveUp();
                    return;
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    if (selectorRef.current?.selectActive()) {
                      event.preventDefault();
                      return;
                    }
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setDismissedTriggerStart(trigger.start);
                    return;
                  }
                }
              }}
              onChange={(event) => {
                const text = event.target.value;
                const pos = event.target.selectionStart ?? text.length;
                setCursor(pos);
                conversation.setDraft(text, pos);
                if (dismissedTriggerStart !== null) {
                  const nextTrigger = detectMentionTrigger(text, pos);
                  if (
                    !nextTrigger ||
                    nextTrigger.start !== dismissedTriggerStart
                  ) {
                    setDismissedTriggerStart(null);
                  }
                }
              }}
            />
            <ComposerEmojiPicker
              disabled={
                conversation.sending ||
                conversation.editing?.saving ||
                conversation.deleting?.pending
              }
              onOpen={() => void customEmojis.refresh()}
              onSelect={insertEmoji}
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
                (!conversation.draft.trim() && !attachments.files.length) ||
                attachments.busy ||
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
    </CustomEmojiCatalogContext.Provider>
  );
}

const createReportRequestId = () => globalThis.crypto.randomUUID();

function MessageContent({
  message,
  mentionNames,
}: {
  message: ChannelMessage;
  mentionNames: ReadonlyMap<string, string>;
}) {
  const segments = messageMentionSegments(message, mentionNames);
  if (!segments.length) {
    return (
      <>
        <p>{message.content}</p>
        <MessageAttachments files={message.attachments} />
      </>
    );
  }
  return (
    <>
      {' '}
      <MessageAttachments files={message.attachments} />
      <p>
        {segments.map((segment, index) =>
          segment.kind === 'mention' ? (
            <span
              key={index}
              className={`mention-pill mention-pill--${segment.target.kind}`}
            >
              {segment.text}
            </span>
          ) : (
            <span key={index}>
              <EmojiText text={segment.text} />
            </span>
          ),
        )}
      </p>
    </>
  );
}
