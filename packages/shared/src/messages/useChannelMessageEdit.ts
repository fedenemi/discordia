import { useEffect, useRef, useState } from 'react';
import {
  ChannelMessagesError,
  channelMessagesErrorMessage,
  validateChannelMessage,
  type ChannelMessage,
  type ChannelMessagesConnection,
  type ChannelConnectionStatus,
} from './channelMessages';

type EditState = Readonly<{
  messageId: string;
  draft: string;
  error: string;
  saving: boolean;
  uncertain: boolean;
}>;
type EditArgs = {
  destination: string;
  messages: readonly ChannelMessage[];
  connection: { current: ChannelMessagesConnection | undefined };
  status: ChannelConnectionStatus;
  historyReady: boolean;
  isSending: () => boolean;
  receive: (message: ChannelMessage) => void;
  failConnection: (failure: unknown) => void;
};

type EditController = {
  argsRef: { current: EditArgs };
  current: { current: EditState | undefined };
  generation: { current: number };
  editing: EditState | undefined;
  setFeedback: (message: string) => void;
  editFeedback: string;
  setEditing: (
    value:
      | EditState
      | undefined
      | ((value: EditState | undefined) => EditState | undefined),
  ) => void;
};

function useEditState(args: EditArgs): EditController {
  const [editing, setEditing] = useState<EditState | undefined>(undefined);
  const [editFeedback, setFeedback] = useState('');
  const current = useRef(editing);
  current.current = editing;
  const argsRef = useRef(args);
  argsRef.current = args;
  const generation = useRef(0);
  return {
    editing,
    setEditing,
    current,
    argsRef,
    generation,
    setFeedback,
    editFeedback,
  };
}

/** Invalidate late outcomes on navigation; require history after an interrupted save. */
function useEditLifecycle(args: EditArgs, controller: EditController) {
  const { current, generation, setEditing, setFeedback } = controller;
  useEffect(() => {
    generation.current += 1;
    current.current = undefined;
    setEditing(undefined);
    setFeedback('');
    return () => {
      generation.current += 1;
    };
  }, [args.destination, current, generation, setEditing, setFeedback]);
  useEffect(() => {
    if (args.status !== 'connected' && current.current?.saving) {
      generation.current += 1;
      setEditing(
        (value) =>
          value && {
            ...value,
            saving: false,
            uncertain: true,
            error: channelMessagesErrorMessage(
              new ChannelMessagesError('', 'uncertain'),
            ),
          },
      );
    } else if (args.historyReady && current.current?.uncertain) {
      setEditing((value) => value && { ...value, uncertain: false });
    }
  }, [args.status, args.historyReady, current, generation, setEditing]);
}

/** A received tombstone or completed history absence retires an editor, including late saves. */
function useRemovedEdit(args: EditArgs, controller: EditController) {
  const { current, generation, setEditing, setFeedback } = controller;
  useEffect(() => {
    if (
      current.current &&
      !args.messages.some(
        (message) => message.id === current.current?.messageId,
      )
    ) {
      generation.current += 1;
      current.current = undefined;
      setEditing(undefined);
      setFeedback('El mensaje fue eliminado.');
    }
    // This effect reacts to removal from the visible shared list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.messages]);
}

function createEditActions(controller: EditController) {
  const { current, generation, setEditing, argsRef } = controller;
  return {
    startEdit(message: ChannelMessage) {
      if (
        !message.own ||
        message.content === null ||
        message.deletedAt ||
        current.current ||
        argsRef.current.isSending() ||
        argsRef.current.status !== 'connected' ||
        !argsRef.current.historyReady
      )
        return;
      if (!argsRef.current.connection.current?.edit) return;
      generation.current += 1;
      controller.setFeedback('');
      const next = {
        messageId: message.id,
        draft: message.content,
        error: '',
        saving: false,
        uncertain: false,
      };
      current.current = next;
      setEditing(next);
    },
    cancelEdit() {
      if (current.current?.saving) return;
      generation.current += 1;
      current.current = undefined;
      setEditing(undefined);
    },
    setEditDraft(draft: string) {
      if (!current.current || current.current.saving) return;
      current.current = { ...current.current, draft, error: '' };
      setEditing(current.current);
    },
    saveEdit: () => saveChannelEdit(controller),
    isSaving: () => Boolean(current.current?.saving),
    isEditing: () => Boolean(current.current),
  };
}

/**
 * Own the edit draft separately from creation. A lost ACK is uncertain because
 * edits have no idempotency key: close/recover before allowing explicit retry.
 * Connection and destination identity prevent late results from editing another
 * conversation, while cancelling an unsent draft has no server side effect.
 */
export function useChannelMessageEdit(args: EditArgs) {
  const controller = useEditState(args);
  useEditLifecycle(args, controller);
  useRemovedEdit(args, controller);
  const { editing } = controller;
  return {
    ...createEditActions(controller),
    editing,
    editFeedback: controller.editFeedback,
    canEdit:
      args.status === 'connected' &&
      args.historyReady &&
      Boolean(args.connection.current?.edit),
    canSaveEdit:
      args.status === 'connected' &&
      args.historyReady &&
      !args.isSending() &&
      !editing?.saving &&
      !editing?.uncertain &&
      args.messages.some(
        (message) =>
          message.id === editing?.messageId &&
          message.own &&
          message.content !== null &&
          !message.deletedAt,
      ),
  };
}

function prepareEdit(controller: EditController) {
  const args = controller.argsRef.current;
  const edit = controller.current.current;
  const opened = args.connection.current;
  const message = args.messages.find((item) => item.id === edit?.messageId);
  if (
    !edit ||
    edit.saving ||
    edit.uncertain ||
    args.isSending() ||
    args.status !== 'connected' ||
    !args.historyReady ||
    !opened?.edit
  )
    return;
  if (!message?.own || message.deletedAt || message.content === null) return;
  const invalid = validateChannelMessage(
    edit.draft,
    message.attachments?.length,
  );
  if (invalid) {
    controller.setEditing({ ...edit, error: invalid });
    return;
  }
  const attempt = ++controller.generation.current;
  const isCurrent = () =>
    controller.generation.current === attempt &&
    controller.argsRef.current.destination === args.destination &&
    controller.argsRef.current.connection.current === opened;
  controller.current.current = { ...edit, saving: true, error: '' };
  controller.setEditing(controller.current.current);
  return { args, edit, message, opened, isCurrent };
}

/** Distinguish a definite rejection from a write whose acknowledgement was lost. */
function rejectEdit(
  controller: EditController,
  edit: EditState,
  args: EditArgs,
  failure: unknown,
) {
  const uncertain =
    !(failure instanceof ChannelMessagesError) ||
    ['connection', 'uncertain', 'delivery_failed'].includes(failure.code);
  const next = {
    ...edit,
    saving: false,
    uncertain,
    error: channelMessagesErrorMessage(failure),
  };
  controller.current.current = next;
  controller.setEditing(next);
  if (
    uncertain ||
    (failure instanceof ChannelMessagesError && failure.code === 'forbidden')
  )
    args.failConnection(failure);
}

async function saveChannelEdit(controller: EditController) {
  const prepared = prepareEdit(controller);
  if (!prepared) return;
  const { args, edit, message, opened, isCurrent } = prepared;
  try {
    const persisted = await opened.edit!({
      channelId: message.channelId,
      messageId: message.id,
      content: edit.draft,
    });
    if (!isCurrent()) return;
    if (
      persisted.id !== message.id ||
      !persisted.own ||
      persisted.channelId !== message.channelId ||
      persisted.serverId !== message.serverId
    ) {
      throw new ChannelMessagesError('', 'uncertain');
    }
    args.receive(persisted);
    controller.current.current = undefined;
    controller.setEditing(undefined);
  } catch (failure) {
    if (isCurrent()) rejectEdit(controller, edit, args, failure);
  }
}
