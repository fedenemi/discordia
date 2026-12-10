import { useCallback, useRef, useState } from 'react';
import { mergeChannelMessage, type ChannelMessage } from './channelMessages';
import {
  mergeReactionHistory,
  mergeReactionUpdate,
  reactionRevision,
  reactionSummary,
  type ChannelReactionUpdate,
  type MessageReactionState,
} from './channelReactions';

type MessageList = {
  destination: string;
  messages: readonly ChannelMessage[];
  retired: ReadonlySet<string>;
  reactions: ReadonlyMap<string, MessageReactionState>;
};

function emptyList(destination: string): MessageList {
  return {
    destination,
    messages: [],
    retired: new Set(),
    reactions: new Map(),
  };
}

/** Content and reaction revisions are independent; stale content may carry a fresh summary. */
function receiveMessage(
  current: MessageList,
  message: ChannelMessage,
): MessageList {
  const messages = mergeChannelMessage(current.messages, message);
  const stored = messages.find((row) => row.id === message.id);
  if (
    !stored ||
    stored.sequence !== message.sequence ||
    stored.authorId !== message.authorId ||
    stored.clientMessageId !== message.clientMessageId ||
    Date.parse(stored.createdAt) !== Date.parse(message.createdAt)
  )
    return current;
  const reactions = new Map(current.reactions);
  if (reactions.get(message.id)?.sequence !== message.sequence)
    reactions.delete(message.id);
  if (stored.deletedAt || current.retired.has(message.id))
    reactions.delete(message.id);
  else {
    const state = mergeReactionHistory(reactions.get(message.id), message);
    if (state) reactions.set(message.id, state);
  }
  return { ...current, messages, reactions };
}

/**
 * History excludes tombstones. Retire only IDs represented before a complete
 * refresh, keeping their original sequence for replay without fabricating a
 * backend revision. Permanent local retirement also rejects delayed active state.
 * Messages first received during the read are outside this absence comparison.
 */
function reconcileList(
  current: MessageList,
  page: readonly ChannelMessage[],
  represented: readonly ChannelMessage[],
): MessageList {
  const present = new Set(page.map((message) => message.id));
  const retired = new Set(current.retired);
  for (const message of represented) {
    if (!present.has(message.id)) retired.add(message.id);
  }
  const next = page.reduce(receiveMessage, { ...current, retired });
  const reactions = new Map(next.reactions);
  for (const id of retired) reactions.delete(id);
  return { ...next, reactions };
}

function contiguousSequence(messages: readonly ChannelMessage[], base: number) {
  let contiguous = base;
  for (const message of messages) {
    if (message.sequence === contiguous + 1) contiguous = message.sequence;
  }
  return contiguous > 0 ? contiguous : undefined;
}

function inChannel(
  value: ChannelMessage | ChannelReactionUpdate,
  serverId: string,
  channelId: string,
) {
  return value.serverId === serverId && value.channelId === channelId;
}

/** A tombstone is terminal even when the delayed reaction has a higher revision. */
function receiveReactionUpdate(
  list: MessageList,
  update: ChannelReactionUpdate,
): MessageList {
  const message = list.messages.find((row) => row.id === update.messageId);
  if (
    list.retired.has(update.messageId) ||
    message?.deletedAt ||
    (message && message.sequence !== update.sequence)
  )
    return list;
  const reactions = new Map(list.reactions).set(
    update.messageId,
    mergeReactionUpdate(list.reactions.get(update.messageId), update),
  );
  return { ...list, reactions };
}

function useReceivedMessages(
  serverId: string,
  channelId: string,
  scope: string,
) {
  const destination = JSON.stringify([serverId, channelId, scope]);
  const [state, setState] = useState(() => emptyList(destination));
  const current = useRef(state);
  if (current.current.destination !== destination)
    current.current = emptyList(destination);
  const receive = useCallback(
    (message: ChannelMessage) => {
      if (!inChannel(message, serverId, channelId)) return;
      const next = receiveMessage(current.current, message);
      current.current = next;
      setState(next);
    },
    [channelId, serverId, scope],
  );
  const receiveReaction = useCallback(
    (update: ChannelReactionUpdate) => {
      if (!inChannel(update, serverId, channelId)) return;
      current.current = receiveReactionUpdate(current.current, update);
      setState(current.current);
    },
    [serverId, channelId, scope],
  );
  const reconcileHistory = useCallback(
    (
      page: readonly ChannelMessage[],
      represented: readonly ChannelMessage[],
    ) => {
      const valid = page.filter((message) =>
        inChannel(message, serverId, channelId),
      );
      const next = reconcileList(current.current, valid, represented);
      current.current = next;
      setState(next);
    },
    [serverId, channelId, scope],
  );
  return {
    destination,
    state: state.destination === destination ? state : emptyList(destination),
    current,
    receive,
    receiveReaction,
    reconcileHistory,
  };
}

/** Project independently ordered reaction state only onto active message rows. */
function visibleMessages(list: MessageList): readonly ChannelMessage[] {
  return list.messages
    .filter(
      (message) =>
        !list.retired.has(message.id) &&
        message.content !== null &&
        !message.deletedAt,
    )
    .map((message) => {
      const state = list.reactions.get(message.id);
      return state
        ? {
            ...message,
            reactions: reactionSummary(state),
            reactionsRevision: reactionRevision(state),
          }
        : message;
    });
}

/** Store invisible sequence positions alongside visible messages for creation replay. */
export function useChannelMessageList(
  serverId: string,
  channelId: string,
  scope: string,
) {
  const list = useReceivedMessages(serverId, channelId, scope);
  const base = useRef<{ destination: string; sequence?: number }>({
    destination: list.destination,
  });
  if (base.current.destination !== list.destination)
    base.current = { destination: list.destination };
  const markHistoryLoaded = useCallback(
    (page: readonly ChannelMessage[]) => {
      base.current = {
        destination: list.destination,
        sequence: page.length ? page[0].sequence - 1 : 0,
      };
    },
    [list.destination],
  );
  const getRecoveryCursor = useCallback(
    () =>
      base.current.sequence === undefined
        ? undefined
        : contiguousSequence(
            list.current.current.messages,
            base.current.sequence,
          ),
    [list.current],
  );
  const representedMessages = useCallback(
    () => list.current.current.messages,
    [list.current],
  );
  return {
    destination: list.destination,
    messages: visibleMessages(list.state),
    receive: list.receive,
    receiveReaction: list.receiveReaction,
    reconcileHistory: list.reconcileHistory,
    representedMessages,
    markHistoryLoaded,
    getRecoveryCursor,
  };
}
