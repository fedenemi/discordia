import { PublicProfileTrigger } from '../profile/ConnectedPublicProfile';
import { loadWebConfig } from '../../core/config';
import {
  AttachmentDraftPreview,
  AttachmentPicker,
  MessageAttachments,
} from '../messages/Attachments';
import { PrivateCallButton } from '../privateCalls/PrivateCalls';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  useAttachmentDraft,
  type DirectMessage,
  type DirectMessagesViewModel,
  type DirectRecipient,
} from '@discordia/shared';
import { MessageAvatar } from '../messages/MessageAvatar';
import { UserBlockDialog } from '../userBlocks/UserBlockDialog';
import '../messages/messages.css';
import './direct-messages.css';

const connectionLabel = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  disconnected: 'Desconectado',
  recovering: 'Recuperando mensajes…',
};

function ActionIcon({ d }: { d: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

export function DirectMessages({
  model,
  ownAvatarUrl,
}: {
  model: DirectMessagesViewModel;
  ownAvatarUrl?: string | null;
}) {
  const attachments = useAttachmentDraft(
    model.selected?.userId ?? '',
    { recipient_id: model.selected?.userId ?? '' },
    () => loadWebConfig().apiBaseUrl,
  );
  const send = () =>
    attachments.files.length && model.sendAttachments
      ? attachments.send(model.draft, model.sendAttachments)
      : model.send();
  const heading = useRef<HTMLHeadingElement>(null);
  const contactAction = useRef<HTMLButtonElement>(null);
  const [blockTarget, setBlockTarget] = useState<DirectRecipient | null>(null);
  useEffect(() => {
    if (model.selected) heading.current?.focus();
  }, [model.selected?.userId]);

  const canSend =
    (Boolean(model.draft.trim()) || attachments.files.length > 0) &&
    !attachments.busy &&
    !model.pending &&
    !model.uncertain &&
    model.connection === 'connected';

  return (
    <section
      className="direct-messages"
      data-selected={Boolean(model.selected)}
      aria-label="Mensajes directos"
    >
      <aside className="dm-list" aria-label="Conversaciones">
        <h2>Mensajes directos</h2>
        {!model.selected && (
          <>
            <p role="status">{connectionLabel[model.connection]}</p>
            {model.error && (
              <div role="alert">
                {model.error} <button onClick={model.retry}>Reintentar</button>
              </div>
            )}
          </>
        )}
        {model.loadingConversations && (
          <p role="status">Cargando conversaciones…</p>
        )}
        {!model.loadingConversations && !model.conversations.length && (
          <p>
            Todavía no tenés conversaciones. Elegí un miembro para escribirle.
          </p>
        )}
        <ul>
          {model.conversations.map((conversation) => (
            <li key={conversation.id}>
              <button
                type="button"
                aria-current={
                  model.selected?.userId === conversation.recipient.userId
                    ? 'true'
                    : undefined
                }
                onClick={() => model.select(conversation.recipient)}
              >
                <MessageAvatar src={conversation.recipient.avatarUrl} />{' '}
                {conversation.recipient.name}
              </button>
            </li>
          ))}
        </ul>
        {model.hasMoreConversations && (
          <button
            disabled={model.loadingMore}
            onClick={model.loadMoreConversations}
          >
            Cargar más conversaciones
          </button>
        )}
      </aside>
      <div className="dm-conversation">
        {model.selected ? (
          <>
            <header>
              <button className="dm-back" onClick={model.back}>
                Volver a conversaciones
              </button>
              <div className="dm-heading-person">
                <PublicProfileTrigger
                  userId={model.selected.userId}
                  label={`Ver perfil de ${model.selected.name}`}
                >
                  <MessageAvatar src={model.selected.avatarUrl} />
                  <h2 ref={heading} tabIndex={-1}>
                    {model.selected.name}
                  </h2>
                </PublicProfileTrigger>
              </div>
              <button
                ref={contactAction}
                type="button"
                className="dm-contact-management"
                aria-label={`Administrar contacto privado con ${model.selected.name}`}
                onClick={() => setBlockTarget(model.selected)}
              >
                Bloquear o desbloquear
              </button>
              <span role="status">{connectionLabel[model.connection]}</span>
              <PrivateCallButton
                conversationId={model.conversationId}
                name={model.selected.name}
              />
            </header>
            <div className="dm-history" aria-label="Historial de mensajes">
              {model.loadingHistory && <p role="status">Cargando historial…</p>}
              {model.hasMoreHistory && (
                <button
                  disabled={model.loadingMore}
                  onClick={model.loadMoreHistory}
                >
                  Cargar más mensajes
                </button>
              )}
              {!model.loadingHistory && !model.messages.length && (
                <p>Empezá la conversación con un mensaje.</p>
              )}
              {model.messages.map((message, index) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  model={model}
                  avatarUrl={
                    message.own ? ownAvatarUrl : model.selected?.avatarUrl
                  }
                  continuation={
                    index > 0 && model.messages[index - 1].own === message.own
                  }
                />
              ))}
            </div>
            {model.uncertain && (
              <p role="status">
                No sabemos si se envió. Revisá el resultado antes de continuar.
              </p>
            )}
            {model.error && (
              <div role="alert">
                {model.error} <button onClick={model.retry}>Reintentar</button>
              </div>
            )}
            <form
              className="message-composer dm-composer"
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <label className="visually-hidden" htmlFor="dm-draft">
                Mensaje para {model.selected.name}
              </label>
              <AttachmentDraftPreview draft={attachments} />
              <div className="message-input-bar">
                <AttachmentPicker
                  draft={attachments}
                  disabled={model.pending || model.uncertain}
                />
                <textarea
                  rows={1}
                  id="dm-draft"
                  placeholder={`Escribí a ${model.selected.name}`}
                  readOnly={attachments.busy || attachments.locked}
                  value={model.draft}
                  onChange={(event) => model.setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key !== 'Enter' ||
                      event.shiftKey ||
                      event.nativeEvent.isComposing
                    )
                      return;
                    event.preventDefault();
                    if (!event.repeat && canSend) send();
                  }}
                />
                <button
                  disabled={
                    (!model.draft.trim() && !attachments.files.length) ||
                    attachments.busy ||
                    model.pending ||
                    model.uncertain ||
                    model.connection !== 'connected'
                  }
                >
                  {model.pending ? 'Enviando…' : 'Enviar'}
                </button>
              </div>
            </form>
          </>
        ) : (
          <p className="dm-placeholder">
            Elegí una conversación para ver los mensajes.
          </p>
        )}
      </div>
      {blockTarget && (
        <UserBlockDialog
          target={blockTarget}
          close={() => setBlockTarget(null)}
          restoreFocus={() => contactAction.current?.focus()}
        />
      )}
    </section>
  );
}

function MessageRow({
  message,
  model,
  avatarUrl,
  continuation,
}: {
  message: DirectMessage;
  model: DirectMessagesViewModel;
  avatarUrl?: string | null;
  continuation: boolean;
}) {
  const [editingContent, setEditingContent] = useState<string | null>(null);
  const editing =
    editingContent !== null &&
    editingContent === message.content &&
    !message.deleted;
  const [draft, setDraft] = useState(message.content);
  const [confirming, setConfirming] = useState(false);
  const canAct =
    !model.pending && !model.uncertain && model.connection === 'connected';

  return (
    <article
      className={`message dm-message${continuation ? ' message--continuation' : ''}${editing ? ' message--editing' : ''}`}
    >
      {!continuation && <MessageAvatar src={avatarUrl} />}
      <div className="message-body">
        <strong className={continuation ? 'visually-hidden' : undefined}>
          {message.author}
        </strong>
        {message.pending && <small> Enviando…</small>}
        {editing ? (
          <form
            className="message-editor dm-editor"
            onSubmit={(event) => {
              event.preventDefault();
              model.edit(message.id, draft);
            }}
          >
            <label>
              Editar mensaje
              <textarea
                autoFocus
                className="message-editable"
                aria-keyshortcuts="Enter Escape Shift+Enter"
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Escape' && !model.pending) {
                    event.preventDefault();
                    setEditingContent(null);
                  } else if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    if (
                      !event.repeat &&
                      (draft.trim() || message.attachments?.length) &&
                      canAct
                    )
                      model.edit(message.id, draft);
                  }
                }}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <button
              disabled={
                (!draft.trim() && !message.attachments?.length) || !canAct
              }
            >
              Guardar
            </button>
            <button
              type="button"
              disabled={model.pending}
              onClick={() => setEditingContent(null)}
            >
              Cancelar
            </button>
          </form>
        ) : (
          <>
            <p>{message.content}</p>
            <MessageAttachments files={message.attachments} />
          </>
        )}
        {message.edited && <span className="message-edited">editado</span>}
      </div>
      {message.own && !message.deleted && !message.pending && !editing && (
        <div
          className="message-actions dm-actions"
          role="group"
          aria-label="Acciones del mensaje"
        >
          <button
            className="message-actions-button"
            aria-label="Editar"
            disabled={!canAct}
            onClick={() => {
              setDraft(message.content);
              setEditingContent(message.content);
            }}
          >
            <ActionIcon d="m16 4 4 4M4 20l4-1L20 7a2.1 2.1 0 0 0-3-3L5 16l-1 4Z" />
          </button>
          <button
            className="message-actions-button message-action-delete"
            aria-label="Eliminar"
            disabled={!canAct}
            onClick={() => setConfirming(true)}
          >
            <ActionIcon d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" />
          </button>
        </div>
      )}
      {confirming &&
        !message.deleted &&
        createPortal(
          <DirectDeleteConfirmation
            model={model}
            onCancel={() => setConfirming(false)}
            onConfirm={() => model.delete(message.id)}
          />,
          document.body,
        )}
    </article>
  );
}

/** Keep the confirmation above the workspace and trap keyboard focus cleanly. */
function DirectDeleteConfirmation({
  model,
  onCancel,
  onConfirm,
}: {
  model: DirectMessagesViewModel;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const background = document.querySelector<HTMLElement>('.direct-messages');
    if (background) background.inert = true;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      if (background) background.inert = false;
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !model.pending) {
      event.preventDefault();
      onCancel();
    }
    if (event.key !== 'Tab') return;
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ),
    ];
    if (!buttons.length) {
      event.preventDefault();
      event.currentTarget.focus();
    } else if (event.shiftKey && document.activeElement === buttons[0]) {
      event.preventDefault();
      buttons.at(-1)?.focus();
    } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
      event.preventDefault();
      buttons[0]?.focus();
    }
  };

  return (
    <div className="message-confirmation-backdrop">
      <div
        ref={dialog}
        className="message-confirmation"
        role="dialog"
        aria-modal="true"
        aria-label="Eliminar mensaje"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <h2>¿Eliminar este mensaje?</h2>
        <p>Se eliminará para todos y no se podrá recuperar.</p>
        {model.error && (
          <div role="alert">
            {model.error}{' '}
            <button
              type="button"
              disabled={model.pending}
              onClick={model.retry}
            >
              Recuperar conexión
            </button>
          </div>
        )}
        <div className="message-edit-actions">
          <button type="button" disabled={model.pending} onClick={onCancel}>
            Cancelar
          </button>
          <button
            type="button"
            className="servers-danger"
            disabled={
              model.pending ||
              model.uncertain ||
              model.connection !== 'connected'
            }
            onClick={onConfirm}
          >
            Confirmar eliminación
          </button>
        </div>
      </div>
    </div>
  );
}
