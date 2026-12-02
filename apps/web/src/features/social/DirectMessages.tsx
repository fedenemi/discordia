import {
  useAttachmentDraft,
  type DirectConversation,
  type DirectMessage,
  type DirectMessagesViewModel,
} from '@discordia/shared';
import { motion } from 'motion/react';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';

import { Icon } from '../../design/icons';
import { riseIn, spring } from '../../design/motion';
import { Avatar, Button, IconButton } from '../../design/primitives';
import { Attachments } from '../messages/MessageParts';
import '../messages/messages.css';
import { fullTime, prepareFiles, shortTime } from '../messages/timeline';
import { StartCallButton } from '../voice/Calls';
import { PresenceAvatar, usePeople } from './people';
import './social.css';

type Model = DirectMessagesViewModel;

type ListProps = { model: Model };

/** Conversation list for the Home sidebar, newest activity first. */
export function DirectList({ model }: ListProps) {
  if (model.loadingConversations && model.conversations.length === 0) {
    return <p className="channel-list__empty">Cargando conversaciones…</p>;
  }
  if (model.conversations.length === 0) {
    return (
      <p className="channel-list__empty">
        Todavía no hay conversaciones. Abrí el perfil de alguien para
        escribirle.
      </p>
    );
  }
  return (
    <ul className="dm-list">
      {model.conversations.map((conversation) => (
        <DirectRowItem
          key={conversation.id}
          conversation={conversation}
          model={model}
        />
      ))}
      {model.hasMoreConversations ? (
        <li>
          <Button variant="ghost" onClick={model.loadMoreConversations}>
            Ver más
          </Button>
        </li>
      ) : null}
    </ul>
  );
}

function DirectRowItem({
  conversation,
  model,
}: ListProps & { conversation: DirectConversation }) {
  const { recipient } = conversation;
  const current = model.selected?.userId === recipient.userId;
  return (
    <motion.li variants={riseIn} initial="hidden" animate="visible" layout>
      <button
        type="button"
        className={`channel-row ${current ? 'is-selected' : ''}`}
        aria-current={current ? 'page' : undefined}
        onClick={() => model.select(recipient)}
      >
        {current ? (
          <motion.span
            layoutId="dm-highlight"
            className="channel-row__highlight"
            transition={spring('snappy')}
          />
        ) : null}
        <span className="dm-list__avatar">
          <PresenceAvatar
            userId={recipient.userId}
            name={recipient.name}
            src={recipient.avatarUrl}
            size={24}
          />
        </span>
        <span className="channel-row__name">{recipient.name}</span>
      </button>
    </motion.li>
  );
}

type DirectTimelineRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'message'; key: string; message: DirectMessage; compact: boolean };

const GROUP_WINDOW_MS = 7 * 60 * 1000;
const dayLabel = new Intl.DateTimeFormat('es-AR', { dateStyle: 'long' });

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function buildDirectTimeline(
  messages: readonly DirectMessage[],
): DirectTimelineRow[] {
  const rows: DirectTimelineRow[] = [];
  let previous: DirectMessage | undefined;
  for (const message of messages) {
    const at = message.createdAt ? new Date(message.createdAt) : undefined;
    const before = previous?.createdAt
      ? new Date(previous.createdAt)
      : undefined;
    const sameDay =
      at !== undefined && before !== undefined && dayKey(before) === dayKey(at);
    if (at && !sameDay) {
      rows.push({
        kind: 'day',
        key: `day-${dayKey(at)}`,
        label: dayLabel.format(at),
      });
    }
    const withinWindow =
      !at ||
      !before ||
      (sameDay && at.getTime() - before.getTime() < GROUP_WINDOW_MS);
    const compact = Boolean(
      previous &&
      previous.own === message.own &&
      !previous.deleted &&
      !message.deleted &&
      withinWindow,
    );
    rows.push({ kind: 'message', key: message.id, message, compact });
    previous = message;
  }
  return rows;
}

type BubbleProps = {
  message: DirectMessage;
  model: Model;
  compact: boolean;
  ownAvatarUrl?: string | null;
};

/** Inline editor for one of the user's own direct messages. */
function EditBubble({
  message,
  model,
  onDone,
}: {
  message: DirectMessage;
  model: Model;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(message.content);
  const hasAttachments = (message.attachments?.length ?? 0) > 0;
  function save() {
    if ((hasAttachments || draft.trim()) && draft !== message.content) {
      model.edit(message.id, draft);
    }
    onDone();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    save();
  }
  return (
    <form className="message__edit" onSubmit={submit}>
      <textarea
        aria-label="Editar mensaje"
        value={draft}
        rows={Math.min(8, draft.split('\n').length)}
        autoFocus
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onDone();
          else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            save();
          }
        }}
      />
      <div className="message__edit-actions">
        <Button variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit">Guardar</Button>
      </div>
    </form>
  );
}

function DirectMessageBody({
  message,
  model,
  editing,
  onDone,
}: {
  message: DirectMessage;
  model: Model;
  editing: boolean;
  onDone: () => void;
}) {
  if (message.deleted) {
    return <p className="message__tombstone">Mensaje eliminado.</p>;
  }
  if (editing) {
    return <EditBubble message={message} model={model} onDone={onDone} />;
  }
  return (
    <>
      {message.content || message.edited ? (
        <p className="message__text">
          {message.content}
          {message.edited ? (
            <span className="message__edited">
              {message.content ? ' (editado)' : '(editado)'}
            </span>
          ) : null}
        </p>
      ) : null}
      <Attachments items={message.attachments ?? []} />
    </>
  );
}

function DirectMessageHeader({
  message,
  recipient,
}: {
  message: DirectMessage;
  recipient: Model['selected'];
}) {
  const { openProfile } = usePeople();
  return (
    <header className="message__header">
      {!message.own && recipient ? (
        <button
          type="button"
          className="message__author"
          onClick={() => openProfile(recipient.userId)}
        >
          {message.author}
        </button>
      ) : (
        <strong className="message__author">{message.author}</strong>
      )}
      {message.createdAt ? (
        <time dateTime={message.createdAt}>{fullTime(message.createdAt)}</time>
      ) : null}
    </header>
  );
}

function Bubble({ message, model, compact, ownAvatarUrl }: BubbleProps) {
  const [editing, setEditing] = useState(false);
  const recipient = model.selected;
  const avatarUrl = message.own ? ownAvatarUrl : recipient?.avatarUrl;
  const classes = [
    'message',
    compact ? 'message--compact' : '',
    message.pending ? 'dm-message--pending' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <motion.li
      className={classes}
      variants={riseIn}
      initial="hidden"
      animate="visible"
    >
      <div className="message__gutter">
        {compact ? (
          message.createdAt ? (
            <time dateTime={message.createdAt}>
              {shortTime(message.createdAt)}
            </time>
          ) : null
        ) : (
          <Avatar name={message.author} src={avatarUrl} size={32} />
        )}
      </div>
      <div className="message__main">
        {compact ? null : (
          <DirectMessageHeader message={message} recipient={recipient} />
        )}
        <DirectMessageBody
          message={message}
          model={model}
          editing={editing}
          onDone={() => setEditing(false)}
        />
      </div>
      {message.own && !message.deleted && !message.pending && !editing ? (
        <div className="message__toolbar" role="toolbar" aria-label="Acciones">
          <IconButton label="Editar" onClick={() => setEditing(true)}>
            <Icon name="edit" size={15} />
          </IconButton>
          <IconButton label="Eliminar" onClick={() => model.delete(message.id)}>
            <Icon name="trash" size={15} />
          </IconButton>
        </div>
      ) : null}
    </motion.li>
  );
}

const CONNECTION: Record<Model['connection'], string | null> = {
  connected: null,
  connecting: 'Conectando…',
  recovering: 'Recuperando la conversación…',
  disconnected: 'Sin conexión.',
};

/** Connection, failure and uncertain-send notices above the composer. */
function Notices({ model }: ListProps) {
  const connection = CONNECTION[model.connection];
  if (!connection && !model.error && !model.uncertain) return null;
  return (
    <div className="conversation__status" role="status">
      {model.error ??
        (model.uncertain
          ? 'No pudimos confirmar el envío. Reintentá para comprobarlo.'
          : connection)}
      {model.error || model.uncertain ? (
        <Button variant="ghost" onClick={model.retry}>
          Reintentar
        </Button>
      ) : null}
    </div>
  );
}

type DirectFiles = ReturnType<typeof useAttachmentDraft>;

function DirectFileChips({ files }: { files: DirectFiles }) {
  if (files.files.length === 0) return null;
  return (
    <ul className="composer__files">
      {files.files.map((file, index) => (
        <li key={`${file.filename}-${index}`}>
          <Icon name="file" size={14} />
          <span>{file.filename}</span>
          <button
            type="button"
            aria-label={`Quitar ${file.filename}`}
            disabled={files.busy || files.locked}
            onClick={() => files.remove(index)}
          >
            <Icon name="close" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function DirectAttachButton({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (list: FileList | null | undefined) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        label="Adjuntar archivos"
        disabled={disabled}
        onClick={() => picker.current?.click()}
      >
        <Icon name="attach" />
      </IconButton>
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept="image/jpeg,image/png,image/webp,application/pdf"
        aria-label="Archivos para adjuntar"
        onChange={(event) => {
          onFiles(event.target.files);
          event.target.value = '';
        }}
      />
    </>
  );
}

function useDirectComposer(model: Model, attachmentsBase?: string) {
  const recipient = model.selected;
  const canAttach = Boolean(
    model.sendAttachments && recipient && attachmentsBase,
  );
  const files = useAttachmentDraft(
    `direct:${recipient?.userId ?? ''}`,
    { recipient_id: recipient?.userId ?? '' },
    attachmentsBase ?? '',
  );
  function addFiles(list: FileList | null | undefined) {
    if (!canAttach) return;
    const chosen = [...(list ?? [])];
    if (chosen.length > 0) {
      void files.add((signal) => prepareFiles(chosen, signal));
    }
  }
  function submit() {
    if (files.files.length > 0 && model.sendAttachments) {
      void files.send(model.draft, model.sendAttachments);
    } else {
      model.send();
    }
  }
  return { name: recipient?.name ?? '', canAttach, files, addFiles, submit };
}

function DirectComposer({
  model,
  attachmentsBase,
}: ListProps & { attachmentsBase?: string }) {
  const composer = useDirectComposer(model, attachmentsBase);
  const { files } = composer;
  const hasContent = Boolean(model.draft.trim()) || files.files.length > 0;
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      composer.submit();
    }
  }
  return (
    <div
      className="composer"
      onDragOver={(event: DragEvent) => event.preventDefault()}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        composer.addFiles(event.dataTransfer.files);
      }}
    >
      <DirectFileChips files={files} />
      <div className="composer__row">
        {composer.canAttach ? (
          <DirectAttachButton
            disabled={model.pending || files.locked}
            onFiles={composer.addFiles}
          />
        ) : null}
        <textarea
          className="composer__input"
          aria-label={`Mensaje para ${composer.name}`}
          placeholder={`Escribile a ${composer.name}`}
          rows={Math.min(8, model.draft.split('\n').length)}
          value={model.draft}
          onChange={(event) => model.setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(event: ClipboardEvent) =>
            composer.addFiles(event.clipboardData.files)
          }
        />
        <IconButton
          label="Enviar"
          disabled={model.pending || files.busy || !hasContent}
          onClick={composer.submit}
        >
          <Icon name="send" />
        </IconButton>
      </div>
      {files.error ? (
        <p className="composer__error" role="alert">
          {files.error}
        </p>
      ) : null}
    </div>
  );
}

type ConversationProps = ListProps & {
  ownAvatarUrl?: string | null;
  attachmentsBase?: string;
};

/**
 * The open direct conversation. Order, pending state and errors all come from
 * the shared session; this view pins the list to the newest message and binds
 * the composer.
 */
export function DirectConversationView({
  model,
  ownAvatarUrl,
  attachmentsBase,
}: ConversationProps) {
  const list = useRef<HTMLDivElement>(null);
  const count = model.messages.length;
  useLayoutEffect(() => {
    const element = list.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [count]);
  const rows = buildDirectTimeline(model.messages);

  return (
    <div className="conversation">
      <div ref={list} className="conversation__scroll">
        {model.hasMoreHistory ? (
          <div className="conversation__edge">
            <Button
              variant="ghost"
              busy={model.loadingMore}
              onClick={model.loadMoreHistory}
            >
              Ver mensajes anteriores
            </Button>
          </div>
        ) : model.loadingHistory ? (
          <p className="conversation__edge">Cargando…</p>
        ) : (
          <p className="conversation__edge">Este es el comienzo del chat.</p>
        )}
        <ol className="conversation__list" aria-label="Mensajes">
          {rows.map((row) =>
            row.kind === 'day' ? (
              <li key={row.key} className="conversation__day" role="separator">
                <span>{row.label}</span>
              </li>
            ) : (
              <Bubble
                key={row.key}
                message={row.message}
                model={model}
                compact={row.compact}
                ownAvatarUrl={ownAvatarUrl}
              />
            ),
          )}
        </ol>
      </div>
      <Notices model={model} />
      <DirectComposer model={model} attachmentsBase={attachmentsBase} />
    </div>
  );
}

/** Top bar of a direct conversation; the name opens the profile card. */
export function DirectHeader({ model }: ListProps) {
  const { openProfile } = usePeople();
  const recipient = model.selected;
  if (!recipient) return <h1>Inicio</h1>;
  return (
    <>
      <button
        type="button"
        className="dm-header"
        onClick={() => openProfile(recipient.userId)}
      >
        <PresenceAvatar
          userId={recipient.userId}
          name={recipient.name}
          src={recipient.avatarUrl}
          size={24}
        />
        <h1>{recipient.name}</h1>
      </button>
      <span className="shell__topbar-spacer" />
      <StartCallButton conversationId={model.conversationId} />
    </>
  );
}
