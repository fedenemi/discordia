import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { type ChannelMessage, useChannelMessages } from '@discordia/shared';

type Props = {
  message: ChannelMessage;
  conversation: ReturnType<typeof useChannelMessages>;
};

/** Restore the action while its row exists; otherwise move past the removed row. */
export function restoreMessageFocus(messageId: string, sequence: number) {
  const trigger = document.getElementById(`message-actions-${messageId}`);
  if (trigger) {
    trigger.focus();
    return;
  }
  const next = [
    ...document.querySelectorAll<HTMLElement>('.message[data-sequence]'),
  ].find((row) => Number(row.dataset.sequence) > sequence);
  (next ?? document.getElementById('channel-message'))?.focus();
}

function moveMenuFocus(event: React.KeyboardEvent<HTMLDivElement>) {
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]',
    ),
  ];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) %
          buttons.length;
  buttons[next]?.focus();
}

function useMessageMenu(
  opened: boolean,
  trigger: RefObject<HTMLButtonElement | null>,
  menu: RefObject<HTMLDivElement | null>,
  close: () => void,
) {
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    if (!opened) return;
    const rect = trigger.current?.getBoundingClientRect();
    if (rect)
      setPosition({
        top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 120)),
        left: Math.max(8, rect.right - 180),
      });
  }, [opened, trigger]);
  useEffect(() => {
    if (!opened) return;
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const outside = (event: PointerEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !menu.current?.contains(event.target as Node)
      )
        closeRef.current();
    };
    const moved = () => closeRef.current();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', moved);
    window.addEventListener('scroll', moved, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', moved);
      window.removeEventListener('scroll', moved, true);
    };
  }, [opened, menu, trigger]);
  return position;
}

function MenuItems({ message, conversation }: Props) {
  return (
    <>
      {message.own && conversation.canEdit && (
        <button
          role="menuitem"
          type="button"
          onClick={() => conversation.startEdit(message)}
        >
          Editar mensaje
        </button>
      )}
      {(message.own || conversation.canManageMessages) &&
        conversation.canDelete && (
          <button
            role="menuitem"
            type="button"
            onClick={() => conversation.startDelete(message)}
          >
            Eliminar mensaje
          </button>
        )}
    </>
  );
}

function ActionMenu({
  message,
  conversation,
  menu,
  trigger,
  position,
}: Props & {
  menu: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  position: { top: number; left: number };
}) {
  return createPortal(
    <div
      ref={menu}
      id={`message-menu-${message.id}`}
      className="message-actions-menu"
      style={position}
      role="menu"
      aria-label="Acciones del mensaje"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          conversation.closeMessageActions();
          trigger.current?.focus();
        } else if (event.key === 'Tab') conversation.closeMessageActions();
        else moveMenuFocus(event);
      }}
    >
      <MenuItems message={message} conversation={conversation} />
    </div>,
    document.body,
  );
}

export function MessageActions({ message, conversation }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const opened = conversation.actionMessageId === message.id;
  const position = useMessageMenu(
    opened,
    trigger,
    menu,
    conversation.closeMessageActions,
  );
  if (
    !(message.own && conversation.canEdit) &&
    !((message.own || conversation.canManageMessages) && conversation.canDelete)
  )
    return null;
  return (
    <>
      <button
        ref={trigger}
        id={`message-actions-${message.id}`}
        className="message-actions-button"
        type="button"
        aria-label={`Acciones del mensaje ${message.sequence}`}
        aria-haspopup="menu"
        aria-expanded={opened}
        aria-controls={opened ? `message-menu-${message.id}` : undefined}
        disabled={
          conversation.sending ||
          Boolean(conversation.editing || conversation.deleting)
        }
        onClick={() =>
          opened
            ? conversation.closeMessageActions()
            : conversation.openMessageActions(message)
        }
      >
        ⋯
      </button>
      {opened && (
        <ActionMenu
          message={message}
          conversation={conversation}
          menu={menu}
          trigger={trigger}
          position={position}
        />
      )}
    </>
  );
}
