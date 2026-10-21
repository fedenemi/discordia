import { useEffect, useRef, useState } from 'react';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesConnection,
  type ChannelConnectionStatus,
} from './channelMessages';

type DeleteState = Readonly<{
  messageId: string;
  pending: boolean;
  recovering: boolean;
  error: string;
}>;
type Selection = Readonly<{
  menuId?: string;
  deleting?: DeleteState;
  feedback: string;
}>;
type DeleteArgs = {
  destination: string;
  messages: readonly ChannelMessage[];
  connection: { current: ChannelMessagesConnection | undefined };
  status: ChannelConnectionStatus;
  historyReady: boolean;
  canManageMessages: boolean;
  isSending: () => boolean;
  isEditing: () => boolean;
  receive: (message: ChannelMessage) => void;
  failConnection: (failure: unknown) => void;
  refreshHistory: () => void;
  refreshNavigation?: () => void;
};

function useDeleteState(args: DeleteArgs) {
  const [selection, setSelection] = useState<Selection>({ feedback: '' });
  const current = useRef(selection);
  const argsRef = useRef(args);
  argsRef.current = args;
  const generation = useRef(0);
  function update(next: Selection) {
    current.current = next;
    setSelection(next);
  }
  return { selection, current, argsRef, generation, update };
}
type Controller = ReturnType<typeof useDeleteState>;

function allowed(args: DeleteArgs, message: ChannelMessage | undefined) {
  return Boolean(message && (message.own || args.canManageMessages === true));
}
function ready(args: DeleteArgs) {
  return args.status === 'connected' && args.historyReady && !args.isSending();
}

/** Invalidate late outcomes and close selections whose authoritative message was removed. */
function useDeleteLifecycle(args: DeleteArgs, controller: Controller) {
  const { current, generation } = controller;
  useEffect(() => {
    generation.current += 1;
    controller.update({ feedback: '' });
    return () => {
      generation.current += 1;
    };
    // Scope changes own this reset; presentation updates must retain the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.destination]);
  useEffect(() => {
    const selected = current.current;
    const id = selected.deleting?.messageId ?? selected.menuId;
    if (id && !args.messages.some((message) => message.id === id)) {
      generation.current += 1;
      controller.update({ feedback: 'El mensaje fue eliminado.' });
    } else if (selected.deleting?.pending && args.status !== 'connected') {
      generation.current += 1;
      controller.update({
        ...selected,
        deleting: {
          ...selected.deleting,
          pending: false,
          recovering: true,
          error: uncertainFeedback,
        },
      });
    } else if (selected.deleting?.recovering && args.historyReady) {
      controller.update({
        ...selected,
        deleting: { ...selected.deleting, recovering: false },
      });
    }
    // Read refs rather than recreating the operation on each state update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.messages, args.status, args.historyReady]);
}

const uncertainFeedback =
  'No recibimos confirmación de la eliminación. Reconectá y actualizá el historial antes de reintentar.';

function startMessageDelete(controller: Controller, message: ChannelMessage) {
  const { current, argsRef, generation, update } = controller;

  const args = argsRef.current;
  if (
    !ready(args) ||
    args.isEditing() ||
    current.current.deleting ||
    !args.connection.current?.delete
  )
    return;
  if (
    !allowed(
      args,
      args.messages.find((item) => item.id === message.id),
    )
  )
    return;
  generation.current += 1;
  update({
    feedback: '',
    deleting: {
      messageId: message.id,
      pending: false,
      recovering: false,
      error: '',
    },
  });
}

function createSelectionActions(controller: Controller) {
  const { current, argsRef, generation, update } = controller;
  return {
    openMessageActions(message: ChannelMessage, allowContactAction = false) {
      const args = argsRef.current;
      if (!ready(args) || args.isEditing() || current.current.deleting) return;
      if (
        !allowContactAction &&
        !allowed(
          args,
          args.messages.find((item) => item.id === message.id),
        )
      )
        return;
      update({ menuId: message.id, feedback: '' });
    },
    closeMessageActions() {
      update({ ...current.current, menuId: undefined });
    },
    startDelete: (message: ChannelMessage) =>
      startMessageDelete(controller, message),
    cancelDelete() {
      if (current.current.deleting?.pending) return;
      generation.current += 1;
      update({ feedback: '' });
    },
    isDeleting: () => Boolean(current.current.deleting?.pending),
    isDeleteActive: () => Boolean(current.current.deleting),
  };
}

function prepareDelete(controller: Controller) {
  const args = controller.argsRef.current;
  const selected = controller.current.current.deleting;
  const message = args.messages.find((item) => item.id === selected?.messageId);
  const opened = args.connection.current;
  if (
    !selected ||
    selected.pending ||
    selected.recovering ||
    !ready(args) ||
    args.isEditing() ||
    !allowed(args, message) ||
    !opened?.delete ||
    !message
  )
    return;
  const generation = ++controller.generation.current;
  const isCurrent = () =>
    controller.generation.current === generation &&
    controller.argsRef.current.destination === args.destination &&
    controller.argsRef.current.connection.current === opened;
  controller.update({
    feedback: '',
    deleting: { ...selected, pending: true, error: '' },
  });
  return { args, selected, message, opened, isCurrent };
}

/** A denial/missing target is deliberately indistinguishable; absence needs a complete history read. */
function rejectDelete(
  controller: Controller,
  selected: DeleteState,
  args: DeleteArgs,
  failure: unknown,
) {
  const code =
    failure instanceof ChannelMessagesError ? failure.code : 'uncertain';
  const uncertain = ['connection', 'uncertain', 'delivery_failed'].includes(
    code,
  );
  controller.update({
    feedback: '',
    deleting: {
      ...selected,
      pending: false,
      recovering: uncertain || code === 'not_found',
      error: uncertain
        ? uncertainFeedback
        : 'No pudimos eliminar este mensaje. Actualizá la conversación o intentá nuevamente.',
    },
  });
  if (uncertain || code === 'forbidden') args.failConnection(failure);
  if (code === 'not_found') {
    args.refreshHistory();
    args.refreshNavigation?.();
  }
}

async function confirmDelete(controller: Controller) {
  const prepared = prepareDelete(controller);
  if (!prepared) return;
  const { args, selected, message, opened, isCurrent } = prepared;
  try {
    const persisted = await opened.delete!({
      channelId: message.channelId,
      messageId: message.id,
    });
    if (!isCurrent()) return;
    if (
      persisted.id !== message.id ||
      persisted.channelId !== message.channelId ||
      persisted.serverId !== message.serverId ||
      !persisted.deletedAt ||
      persisted.content !== null ||
      (persisted.revision ?? 0) < 1
    )
      throw new ChannelMessagesError('', 'uncertain');
    args.receive(persisted);
    controller.update({ feedback: 'Mensaje eliminado.' });
  } catch (failure) {
    if (isCurrent()) rejectDelete(controller, selected, args, failure);
  }
}

/**
 * Own one menu/confirmation and its deletion outcome for both platforms.
 * Nothing disappears optimistically. Unknown outcomes require connection and
 * complete history recovery before an explicit retry; commands are never replayed.
 * Capability is a presentation hint and never substitutes Communications authority.
 */
export function useChannelMessageDelete(args: DeleteArgs) {
  const controller = useDeleteState(args);
  useDeleteLifecycle(args, controller);
  return {
    ...createSelectionActions(controller),
    actionMessageId: controller.selection.menuId,
    deleting: controller.selection.deleting,
    messageFeedback: controller.selection.feedback,
    canDelete: ready(args) && Boolean(args.connection.current?.delete),
    canConfirmDelete:
      ready(args) &&
      Boolean(args.connection.current?.delete) &&
      !controller.selection.deleting?.pending &&
      !controller.selection.deleting?.recovering &&
      allowed(
        args,
        args.messages.find(
          (message) => message.id === controller.selection.deleting?.messageId,
        ),
      ),
    confirmDelete: () => confirmDelete(controller),
  };
}
