import { useEffect, useRef, useState } from 'react';
import {
  ChannelMessagesError,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesConnection,
} from './channelMessages';
import {
  channelReactionOptions,
  type ChannelReactionUpdate,
  type UnicodeReaction,
} from './channelReactions';

export type ChannelReactionOperation = Readonly<{
  messageId: string;
  emoji: UnicodeReaction;
  reacted: boolean;
  pending: boolean;
  uncertain: boolean;
  recovering: boolean;
  error: string;
}>;
type Args = {
  destination: string;
  messages: readonly ChannelMessage[];
  connection: { current: ChannelMessagesConnection | undefined };
  status: ChannelConnectionStatus;
  historyReady: boolean;
  isBusy: () => boolean;
  generateRequestId: () => string;
  receiveReaction: (update: ChannelReactionUpdate) => void;
  failConnection: (failure: unknown) => void;
  refreshHistory: () => void;
};
const uncertainFeedback =
  'No recibimos confirmación de la reacción. Reconectá y actualizá el historial antes de reintentar.';

function useReactionController(args: Args) {
  const [operation, setOperation] = useState<ChannelReactionOperation>();
  const current = useRef(operation);
  const argsRef = useRef(args);
  argsRef.current = args;
  const generation = useRef(0);
  function update(value: ChannelReactionOperation | undefined) {
    current.current = value;
    setOperation(value);
  }
  return { operation, current, argsRef, generation, update };
}
type Controller = ReturnType<typeof useReactionController>;
function ready(args: Args) {
  return (
    args.status === 'connected' &&
    args.historyReady &&
    !args.isBusy() &&
    Boolean(args.connection.current?.setReaction)
  );
}

/** Scope retirement wins over late ACKs. Lost results retain the exact desired state for retry. */
function useReactionLifecycle(args: Args, controller: Controller) {
  useEffect(() => {
    controller.generation.current += 1;
    controller.update(undefined);
    return () => {
      controller.generation.current += 1;
    };
    // Only the logical conversation/session resets an operation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.destination]);
  useEffect(() => {
    const selected = controller.current.current;
    if (!selected) return;
    const message = args.messages.find((row) => row.id === selected.messageId);
    if (!message) {
      controller.generation.current += 1;
      controller.update(undefined);
    } else if (selected.pending && args.status !== 'connected') {
      controller.generation.current += 1;
      controller.update({
        ...selected,
        pending: false,
        uncertain: true,
        recovering: true,
        error: uncertainFeedback,
      });
    } else if (selected.recovering && args.historyReady) {
      const own =
        message.reactions?.some(
          (reaction) =>
            reaction.emoji.value === selected.emoji.value &&
            reaction.reactedByMe,
        ) ?? false;
      if (message.reactions !== undefined && own === selected.reacted)
        controller.update(undefined);
      else controller.update({ ...selected, recovering: false });
    }
    // State updates do not restart a command or recovery read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args.messages, args.status, args.historyReady]);
}

function rejectReaction(
  controller: Controller,
  selected: ChannelReactionOperation,
  args: Args,
  failure: unknown,
) {
  const code =
    failure instanceof ChannelMessagesError ? failure.code : 'uncertain';
  const uncertain = ['connection', 'uncertain', 'delivery_failed'].includes(
    code,
  );
  controller.update({
    ...selected,
    pending: false,
    uncertain,
    recovering: uncertain || code === 'not_found',
    error: uncertain
      ? uncertainFeedback
      : code === 'forbidden'
        ? 'No tenés permiso para agregar esta reacción.'
        : 'No pudimos cambiar la reacción. Intentá nuevamente.',
  });
  if (uncertain)
    args.failConnection(new ChannelMessagesError('', 'connection'));
  if (code === 'not_found') args.refreshHistory();
}

/** No optimistic count/presence changes. Only persisted state enters the shared message list. */
async function executeReaction(
  controller: Controller,
  selected: ChannelReactionOperation,
) {
  const args = controller.argsRef.current;
  const opened = args.connection.current;
  if (!ready(args) || !opened?.setReaction) return;
  const generation = ++controller.generation.current;
  const isCurrent = () =>
    controller.generation.current === generation &&
    controller.argsRef.current.destination === args.destination &&
    controller.argsRef.current.connection.current === opened;
  controller.update({
    ...selected,
    pending: true,
    recovering: false,
    error: '',
  });
  try {
    const result = await opened.setReaction({
      requestId: args.generateRequestId(),
      channelId: args.messages.find((row) => row.id === selected.messageId)!
        .channelId,
      messageId: selected.messageId,
      emoji: selected.emoji,
      reacted: selected.reacted,
    });
    if (!isCurrent()) return;
    const message = controller.argsRef.current.messages.find(
      (row) => row.id === selected.messageId,
    );
    if (
      !message ||
      result.serverId !== message.serverId ||
      result.channelId !== message.channelId ||
      result.messageId !== selected.messageId ||
      result.sequence !== message.sequence ||
      result.emoji.value !== selected.emoji.value ||
      !result.own ||
      result.reactedByUser !== selected.reacted
    )
      throw new ChannelMessagesError('', 'uncertain');
    args.receiveReaction(result);
    controller.update(undefined);
  } catch (failure) {
    if (isCurrent()) rejectReaction(controller, selected, args, failure);
  }
}

function selectReaction(
  controller: Controller,
  messageId: string,
  emoji: UnicodeReaction,
) {
  const args = controller.argsRef.current;
  if (
    !ready(args) ||
    controller.current.current?.pending ||
    controller.current.current?.uncertain ||
    controller.current.current?.recovering
  )
    return Promise.resolve();
  const message = args.messages.find((row) => row.id === messageId);
  if (
    !message ||
    emoji.kind !== 'unicode' ||
    !channelReactionOptions(message.reactions).some(
      (item) => item.value === emoji.value,
    )
  )
    return Promise.resolve();
  const reacted = !message.reactions?.some(
    (item) => item.emoji.value === emoji.value && item.reactedByMe,
  );
  return executeReaction(controller, {
    messageId,
    emoji,
    reacted,
    pending: false,
    uncertain: false,
    recovering: false,
    error: '',
  });
}

/**
 * Shared command owner for both platforms. The palette limits new choices only;
 * existing provider emojis can also be selected or removed. An uncertain command
 * blocks contrary intent until authoritative recovery, and retry is always explicit.
 */
export function useChannelReactions(args: Args) {
  const controller = useReactionController(args);
  useReactionLifecycle(args, controller);
  return {
    reactionOperation: controller.operation,
    canReact:
      ready(args) &&
      !controller.operation?.pending &&
      !controller.operation?.uncertain &&
      !controller.operation?.recovering,
    reactToMessage: (messageId: string, emoji: UnicodeReaction) =>
      selectReaction(controller, messageId, emoji),
    retryReaction: () => {
      const selected = controller.current.current;
      return selected && !selected.pending && !selected.recovering
        ? executeReaction(controller, selected)
        : Promise.resolve();
    },
    isReactionBlocked: () =>
      Boolean(
        controller.current.current?.pending ||
        controller.current.current?.uncertain ||
        controller.current.current?.recovering,
      ),
  };
}
