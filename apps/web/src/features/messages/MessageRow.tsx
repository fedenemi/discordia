import {
  COMMON_REACTION_EMOJIS,
  reactionKey,
  type ChannelMessage,
  type ProfileSummary,
  type ReactionEmoji,
  type useChannelMessages,
} from '@discordia/shared';
import { motion } from 'motion/react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';

import { Icon } from '../../design/icons';
import { riseIn } from '../../design/motion';
import type { MenuAnchor } from '../../design/overlays';
import { Avatar, Button, IconButton } from '../../design/primitives';
import {
  Attachments,
  MessageContent,
  Reactions,
  type Catalog,
} from './MessageParts';
import { usePeople } from '../social/people';
import { fullTime, shortTime } from './timeline';

export type Chat = ReturnType<typeof useChannelMessages>;

export type RowContext = {
  chat: Chat;
  authors: ReadonlyMap<string, ProfileSummary>;
  mentionNames: ReadonlyMap<string, string>;
  catalog: Catalog;
  /** Opens the full action menu for a message (right click or "more"). */
  onMenu: (message: ChannelMessage, anchor: MenuAnchor) => void;
};

const QUICK_REACTIONS = COMMON_REACTION_EMOJIS.slice(0, 3);

function canChange(chat: Chat, message: ChannelMessage) {
  return {
    edit: chat.canEdit && message.own && message.content !== null,
    remove: chat.canDelete && (message.own || chat.canManageMessages),
  };
}

type ToolbarProps = { message: ChannelMessage; context: RowContext };

/** Hover toolbar: the three most common reactions, edit, delete and "more". */
function Toolbar({ message, context }: ToolbarProps) {
  const { chat } = context;
  const allowed = canChange(chat, message);
  return (
    <div className="message__toolbar" role="toolbar" aria-label="Acciones">
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={reactionKey(emoji)}
          type="button"
          className="message__quick"
          aria-label={`Reaccionar con ${emoji.value}`}
          disabled={!chat.canReact}
          onClick={() => void chat.reactToMessage(message.id, emoji)}
        >
          {emoji.value}
        </button>
      ))}
      {allowed.edit ? (
        <IconButton label="Editar" onClick={() => chat.startEdit(message)}>
          <Icon name="edit" size={15} />
        </IconButton>
      ) : null}
      {allowed.remove ? (
        <IconButton label="Eliminar" onClick={() => chat.startDelete(message)}>
          <Icon name="trash" size={15} />
        </IconButton>
      ) : null}
      <IconButton
        label="Más acciones"
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          const box = event.currentTarget.getBoundingClientRect();
          context.onMenu(message, { x: box.left, y: box.bottom + 4 });
        }}
      >
        <Icon name="more" size={15} />
      </IconButton>
    </div>
  );
}

/** Inline editor: Enter saves, Shift+Enter adds a line, Escape cancels. */
function EditForm({ chat }: { chat: Chat }) {
  const editing = chat.editing;
  if (!editing) return null;

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') chat.cancelEdit();
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void chat.saveEdit();
    }
  }

  return (
    <form
      className="message__edit"
      onSubmit={(event: FormEvent) => (event.preventDefault(), chat.saveEdit())}
    >
      <textarea
        aria-label="Editar mensaje"
        value={editing.draft}
        rows={Math.min(8, editing.draft.split('\n').length)}
        autoFocus
        // Start typing after the existing text, not before it.
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onChange={(event) => chat.setEditDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {editing.error ? (
        <p className="message__error" role="alert">
          {editing.error}
        </p>
      ) : null}
      <div className="message__edit-actions">
        <Button variant="ghost" onClick={chat.cancelEdit}>
          Cancelar
        </Button>
        <Button
          type="submit"
          busy={editing.saving}
          disabled={!chat.canSaveEdit}
        >
          Guardar
        </Button>
      </div>
    </form>
  );
}

function Body({ message, context }: ToolbarProps) {
  const { chat, catalog } = context;
  if (message.deletedAt || message.content === null) {
    return <p className="message__tombstone">Mensaje eliminado.</p>;
  }
  if (chat.editing?.messageId === message.id) return <EditForm chat={chat} />;
  const toggle = (emoji: ReactionEmoji) =>
    void chat.reactToMessage(message.id, emoji);
  return (
    <>
      {message.content ? (
        <MessageContent
          message={message}
          mentionNames={context.mentionNames}
          catalog={catalog}
        />
      ) : null}
      <Attachments items={message.attachments ?? []} />
      <Reactions
        reactions={message.reactions ?? []}
        catalog={catalog}
        disabled={!chat.canReact}
        onToggle={toggle}
      />
    </>
  );
}

type MessageRowProps = ToolbarProps & { compact: boolean };

/**
 * One message. A compact row continues the previous author's burst and shows
 * only its time on hover; a full row carries the avatar, name and timestamp.
 * The toolbar appears on hover or keyboard focus, and right click opens the
 * same actions as a menu.
 */
export function MessageRow({ message, context, compact }: MessageRowProps) {
  const author = context.authors.get(message.authorId);
  const name = author?.displayName ?? 'Usuario';
  const deleted = Boolean(message.deletedAt) || message.content === null;
  const { openProfile } = usePeople();
  return (
    <motion.li
      className={`message ${compact ? 'message--compact' : ''}`}
      variants={riseIn}
      initial="hidden"
      animate="visible"
      onContextMenu={(event) => {
        if (deleted) return;
        event.preventDefault();
        context.onMenu(message, { x: event.clientX, y: event.clientY });
      }}
    >
      <div className="message__gutter">
        {compact ? (
          <time dateTime={message.createdAt}>
            {shortTime(message.createdAt)}
          </time>
        ) : (
          <Avatar name={name} src={author?.avatarUrl} size={32} />
        )}
      </div>
      <div className="message__main">
        {compact ? null : (
          <header className="message__header">
            <button
              type="button"
              className="message__author"
              onClick={() => openProfile(message.authorId)}
            >
              {name}
            </button>
            <time dateTime={message.createdAt}>
              {fullTime(message.createdAt)}
            </time>
          </header>
        )}
        <Body message={message} context={context} />
      </div>
      {deleted ? null : <Toolbar message={message} context={context} />}
    </motion.li>
  );
}
