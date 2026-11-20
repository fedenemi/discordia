import type {
  DirectConversation,
  DirectMessage,
  DirectMessagesViewModel,
} from '@discordia/shared';
import { motion } from 'motion/react';
import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';

import { Icon } from '../../design/icons';
import { riseIn, spring } from '../../design/motion';
import { Button, IconButton } from '../../design/primitives';
import { Attachments } from '../messages/MessageParts';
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

type BubbleProps = { message: DirectMessage; model: Model };

/** Inline editor for one of the user's own direct messages. */
function EditBubble({
  message,
  model,
  onDone,
}: BubbleProps & { onDone: () => void }) {
  const [draft, setDraft] = useState(message.content);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() && draft !== message.content) {
      model.edit(message.id, draft);
    }
    onDone();
  }
  return (
    <form className="message__edit" onSubmit={submit}>
      <textarea
        aria-label="Editar mensaje"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onDone();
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

function Bubble({ message, model }: BubbleProps) {
  const [editing, setEditing] = useState(false);
  const state = [
    message.own ? 'is-own' : '',
    message.pending ? 'is-pending' : '',
  ].join(' ');
  return (
    <motion.li
      className={`dm-message ${state}`}
      variants={riseIn}
      initial="hidden"
      animate="visible"
    >
      <strong>{message.author}</strong>
      {message.deleted ? (
        <p className="message__tombstone">Mensaje eliminado.</p>
      ) : editing ? (
        <EditBubble
          message={message}
          model={model}
          onDone={() => setEditing(false)}
        />
      ) : (
        <p className="message__text">
          {message.content}
          {message.edited ? (
            <span className="message__edited"> (editado)</span>
          ) : null}
        </p>
      )}
      <Attachments items={message.attachments ?? []} />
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

function DirectComposer({ model }: ListProps) {
  const name = model.selected?.name ?? '';
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      model.send();
    }
  }
  return (
    <div className="composer">
      <div className="composer__row">
        <textarea
          className="composer__input"
          aria-label={`Mensaje para ${name}`}
          placeholder={`Escribile a ${name}`}
          rows={Math.min(8, model.draft.split('\n').length)}
          value={model.draft}
          onChange={(event) => model.setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <IconButton
          label="Enviar"
          disabled={model.pending || !model.draft.trim()}
          onClick={model.send}
        >
          <Icon name="send" />
        </IconButton>
      </div>
    </div>
  );
}

/**
 * The open direct conversation. Order, pending state and errors all come from
 * the shared session; this view pins the list to the newest message and binds
 * the composer.
 */
export function DirectConversationView({ model }: ListProps) {
  const list = useRef<HTMLDivElement>(null);
  const count = model.messages.length;
  useLayoutEffect(() => {
    const element = list.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [count]);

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
          {model.messages.map((message) => (
            <Bubble key={message.id} message={message} model={model} />
          ))}
        </ol>
      </div>
      <Notices model={model} />
      <DirectComposer model={model} />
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
