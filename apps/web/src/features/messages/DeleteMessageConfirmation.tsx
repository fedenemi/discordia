import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useChannelMessages } from '@discordia/shared';
import { restoreMessageFocus } from './MessageActions';

type Conversation = ReturnType<typeof useChannelMessages>;

function trapFocus(
  event: React.KeyboardEvent<HTMLDivElement>,
  conversation: Conversation,
) {
  if (event.key === 'Escape') {
    event.preventDefault();
    conversation.cancelDelete();
    return;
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
    return;
  }
  if (event.shiftKey && document.activeElement === buttons[0]) {
    event.preventDefault();
    buttons.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
    event.preventDefault();
    buttons[0]?.focus();
  }
}

function useConfirmationFocus(
  conversation: Conversation,
  dialog: RefObject<HTMLDivElement | null>,
) {
  const selected = conversation.deleting!;
  const sequence = useRef(
    conversation.messages.find((message) => message.id === selected.messageId)
      ?.sequence ?? 0,
  );
  useEffect(() => {
    const background = document.querySelector<HTMLElement>('.messages-view');
    const wasInert = background?.inert ?? false;
    if (background) background.inert = true;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      if (background) background.inert = wasInert;
      document.body.style.overflow = overflow;
      restoreMessageFocus(selected.messageId, sequence.current, 'delete');
    };
  }, [selected.messageId]);
  useEffect(() => {
    if (selected.pending) dialog.current?.focus();
    else dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [selected.pending, conversation.status, conversation.historyReady]);
}

/** Recover inside the modal without replaying an uncertain deletion command. */
function RecoveryAction({ conversation }: { conversation: Conversation }) {
  if (!conversation.deleting?.recovering || conversation.forbidden) return null;
  if (conversation.status === 'error' || conversation.status === 'closed') {
    return (
      <button type="button" onClick={conversation.retry}>
        Reconectar
      </button>
    );
  }
  if (conversation.status === 'connecting') {
    return <p role="status">Reconectando…</p>;
  }
  if (conversation.historyReady) return null;
  return (
    <button
      type="button"
      disabled={conversation.loadingHistory}
      onClick={conversation.retryHistory}
    >
      {conversation.loadingHistory
        ? 'Actualizando historial…'
        : 'Reintentar historial'}
    </button>
  );
}

function ConfirmationActions({ conversation }: { conversation: Conversation }) {
  const selected = conversation.deleting!;
  return (
    <div className="message-edit-actions">
      <button
        type="button"
        disabled={selected.pending}
        onClick={conversation.cancelDelete}
      >
        Cancelar
      </button>
      <button
        type="button"
        className="servers-danger"
        disabled={!conversation.canConfirmDelete}
        onClick={() => void conversation.confirmDelete()}
      >
        {selected.pending ? 'Eliminando…' : 'Eliminar'}
      </button>
      <RecoveryAction conversation={conversation} />
    </div>
  );
}

/** The confirmation owns modal focus; disappearance restores the next message or composer. */
export function DeleteMessageConfirmation({
  conversation,
}: {
  conversation: Conversation;
}) {
  const selected = conversation.deleting!;
  const dialog = useRef<HTMLDivElement>(null);
  useConfirmationFocus(conversation, dialog);
  return createPortal(
    <div className="message-confirmation-backdrop">
      <div
        ref={dialog}
        className="message-confirmation"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-message-title"
        aria-describedby="delete-message-description"
        tabIndex={-1}
        aria-busy={selected.pending}
        onKeyDown={(event) => trapFocus(event, conversation)}
      >
        <h2 id="delete-message-title">¿Eliminar este mensaje?</h2>
        <p id="delete-message-description">
          Se eliminará para todos y no se podrá recuperar.
        </p>
        {selected.error && <ActionToast message={selected.error} />}
        <ConfirmationActions conversation={conversation} />
      </div>
    </div>,
    document.body,
  );
}
