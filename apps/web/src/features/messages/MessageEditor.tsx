import { useEffect, useRef } from 'react';
import { restoreMessageFocus } from './MessageActions';
import { useChannelMessages } from '@discordia/shared';

type Props = { conversation: ReturnType<typeof useChannelMessages> };

function EditActions({ conversation }: Props) {
  return (
    <div className="message-edit-actions">
      <button type="submit" disabled={!conversation.canSaveEdit}>
        {conversation.editing?.saving ? 'Guardando…' : 'Guardar'}
      </button>
      <button
        type="button"
        disabled={conversation.editing?.saving}
        onClick={conversation.cancelEdit}
      >
        Cancelar
      </button>
    </div>
  );
}

export function MessageEditor({ conversation }: Props) {
  const edit = conversation.editing!;
  const sequence = useRef(
    conversation.messages.find((message) => message.id === edit.messageId)
      ?.sequence ?? 0,
  );
  useEffect(
    () => () => {
      restoreMessageFocus(edit.messageId, sequence.current);
    },
    [edit.messageId],
  );
  return (
    <form
      className="message-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void conversation.saveEdit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          conversation.cancelEdit();
        }
      }}
    >
      <label htmlFor={`edit-input-${edit.messageId}`}>Editar mensaje</label>
      <textarea
        id={`edit-input-${edit.messageId}`}
        autoFocus
        rows={3}
        value={edit.draft}
        disabled={edit.saving}
        aria-invalid={Boolean(edit.error)}
        aria-describedby={`edit-error-${edit.messageId}`}
        onChange={(event) => conversation.setEditDraft(event.target.value)}
      />
      <p
        id={`edit-error-${edit.messageId}`}
        role={edit.error ? 'alert' : undefined}
      >
        {edit.error}
      </p>
      <EditActions conversation={conversation} />
    </form>
  );
}
