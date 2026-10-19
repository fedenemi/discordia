import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { restoreMessageFocus } from './MessageActions';
import { useChannelMessages } from '@discordia/shared';

type Props = { conversation: ReturnType<typeof useChannelMessages> };

/** Seed plain text once and let the browser own the caret. Shared keeps each
 * input in the existing edit draft, but React must not replace editable children
 * on every keystroke. Closing still restores the original message action.
 */
function useInlineEditorFocus(conversation: Props['conversation']) {
  const edit = conversation.editing!;
  const editor = useRef<HTMLDivElement>(null);
  const initialDraft = useRef(edit.draft);
  const sequence = useRef(
    conversation.messages.find((message) => message.id === edit.messageId)
      ?.sequence ?? 0,
  );
  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    field.textContent = initialDraft.current;
    field.focus();
    const range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [edit.messageId]);
  useEffect(
    () => () => restoreMessageFocus(edit.messageId, sequence.current),
    [edit.messageId],
  );
  return editor;
}

function handleEditKey(
  event: KeyboardEvent<HTMLDivElement>,
  conversation: Props['conversation'],
) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    conversation.cancelEdit();
  } else if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    if (conversation.canSaveEdit) void conversation.saveEdit();
  }
}

export function MessageEditor({ conversation }: Props) {
  const edit = conversation.editing!;
  const editor = useInlineEditorFocus(conversation);
  return (
    <div className="message-editor">
      <div
        ref={editor}
        id={`edit-input-${edit.messageId}`}
        className="message-editable"
        contentEditable={edit.saving ? false : 'plaintext-only'}
        suppressContentEditableWarning
        role="textbox"
        tabIndex={0}
        aria-label="Editar mensaje"
        aria-multiline="true"
        aria-keyshortcuts="Enter Escape Shift+Enter"
        aria-busy={edit.saving}
        aria-disabled={edit.saving}
        aria-invalid={Boolean(edit.error)}
        aria-describedby={`edit-hint-${edit.messageId} edit-error-${edit.messageId}`}
        onInput={(event) =>
          conversation.setEditDraft(event.currentTarget.innerText)
        }
        onKeyDown={(event) => handleEditKey(event, conversation)}
      />
      <span id={`edit-hint-${edit.messageId}`} className="visually-hidden">
        Enter para guardar, Escape para cancelar. Shift+Enter agrega una línea.
      </span>
      {edit.error && (
        <p id={`edit-error-${edit.messageId}`} role="alert">
          {edit.error}
        </p>
      )}
    </div>
  );
}
