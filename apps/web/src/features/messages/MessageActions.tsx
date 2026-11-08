import { type ChannelMessage, useChannelMessages } from '@discordia/shared';
import { useLayoutEffect, useRef } from 'react';
import { ReactionPicker } from './MessageReactions';

type Props = {
  message: ChannelMessage;
  conversation: ReturnType<typeof useChannelMessages>;
  manageContact?: () => void;
  reportMessage?: () => void;
  reportUser?: () => void;
  reportPending?: boolean;
};
export type MessageAction =
  'contact' | 'edit' | 'delete' | 'report-message' | 'report-user';

/** Restore the specific action after editing or confirmation. If its message or
 * permission disappeared, focus the next row or composer instead of a removed UI.
 */
export function restoreMessageFocus(
  messageId: string,
  sequence: number,
  action: MessageAction = 'edit',
) {
  const actions = document.getElementById(`message-actions-${messageId}`);
  const trigger =
    actions?.querySelector<HTMLButtonElement>(
      `[data-message-action="${action}"]:not(:disabled)`,
    ) ?? actions?.querySelector<HTMLButtonElement>('button:not(:disabled)');
  if (trigger) {
    trigger.focus();
    return;
  }
  const next = [
    ...document.querySelectorAll<HTMLElement>('.message[data-sequence]'),
  ].find((row) => Number(row.dataset.sequence) > sequence);
  (next ?? document.getElementById('channel-message'))?.focus();
}

function MessageActionButton({
  action,
  message,
  disabled,
  onClick,
}: {
  action: MessageAction;
  message: ChannelMessage;
  disabled: boolean;
  onClick: () => void;
}) {
  const label =
    action === 'edit'
      ? 'Editar mensaje'
      : action === 'delete'
        ? 'Eliminar mensaje'
        : action === 'contact'
          ? 'Administrar contacto privado'
          : action === 'report-message'
            ? 'Reportar mensaje'
            : 'Reportar usuario';
  return (
    <button
      className={`message-actions-button message-action-${action}`}
      type="button"
      data-message-action={action}
      aria-label={`${label} ${message.sequence}`}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path
          d={
            action === 'edit'
              ? 'm16 4 4 4M4 20l4-1L20 7a2.1 2.1 0 0 0-3-3L5 16l-1 4Z'
              : action === 'delete'
                ? 'M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6'
                : action === 'contact'
                  ? 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM17 8l5 5M22 8l-5 5'
                  : action === 'report-message'
                    ? 'M5 21V4m0 1h11l-2 4 2 4H5'
                    : 'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM18 8v5m0 4v.01'
          }
        />
      </svg>
    </button>
  );
}

/** Direct controls keep edit and deletion admission in their existing shared
 * owners. Deletion still requires its confirmation; this toolbar never sends it.
 */
export function MessageActions({
  message,
  conversation,
  manageContact,
  reportMessage,
  reportUser,
  reportPending = false,
}: Props) {
  const toolbar = useMessageActionFocus(message);
  const canEdit = message.own && conversation.canEdit;
  const canDelete =
    (message.own || conversation.canManageMessages) && conversation.canDelete;
  const canManageContact = !message.own && Boolean(manageContact);
  const canReport = !message.own && Boolean(reportMessage && reportUser);
  const showReaction =
    conversation.canReact ||
    conversation.reactionOperation?.messageId === message.id;
  const disabled =
    conversation.sending ||
    Boolean(conversation.editing || conversation.deleting);
  if (
    !canEdit &&
    !canDelete &&
    !canManageContact &&
    !canReport &&
    !showReaction
  )
    return null;
  return (
    <div
      ref={toolbar}
      id={`message-actions-${message.id}`}
      className="message-actions"
      role="group"
      aria-label={`Acciones del mensaje ${message.sequence}`}
    >
      {showReaction && (
        <ReactionPicker message={message} conversation={conversation} />
      )}
      {canEdit && (
        <MessageActionButton
          action="edit"
          message={message}
          disabled={disabled}
          onClick={() => conversation.startEdit(message)}
        />
      )}
      {canDelete && (
        <MessageActionButton
          action="delete"
          message={message}
          disabled={disabled}
          onClick={() => conversation.startDelete(message)}
        />
      )}
      {canManageContact && (
        <MessageActionButton
          action="contact"
          message={message}
          disabled={disabled}
          onClick={manageContact!}
        />
      )}
      {canReport && (
        <>
          <MessageActionButton
            action="report-message"
            message={message}
            disabled={disabled || reportPending}
            onClick={reportMessage!}
          />
          <MessageActionButton
            action="report-user"
            message={message}
            disabled={disabled || reportPending}
            onClick={reportUser!}
          />
        </>
      )}
    </div>
  );
}

/** Direct toolbar actions can disappear after a remote deletion. Preserve the
 * keyboard destination only in this same conversation; channel navigation must
 * not pull focus back to an old message after reusing the stream container.
 */
function useMessageActionFocus(message: ChannelMessage) {
  const toolbar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = toolbar.current;
    const owner = element?.closest<HTMLElement>('.messages-view');
    return () => {
      if (!element?.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        if (
          owner?.isConnected &&
          owner.dataset.serverId === message.serverId &&
          owner.dataset.channelId === message.channelId
        )
          restoreMessageFocus(message.id, message.sequence, 'delete');
      });
    };
  }, [message.id, message.serverId, message.channelId, message.sequence]);
  return toolbar;
}
