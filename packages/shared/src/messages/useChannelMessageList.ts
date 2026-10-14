import { useCallback, useRef, useState } from 'react';
import { mergeChannelMessage, type ChannelMessage } from './channelMessages';

type MessageList = {
  destination: string;
  messages: readonly ChannelMessage[];
  retired: ReadonlySet<string>;
};

function emptyList(destination: string): MessageList {
  return { destination, messages: [], retired: new Set() };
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
  const messages = page.reduce(
    (rows, message) => mergeChannelMessage(rows, message),
    current.messages,
  );
  return { ...current, messages, retired };
}

function contiguousSequence(messages: readonly ChannelMessage[], base: number) {
  let contiguous = base;
  for (const message of messages) {
    if (message.sequence === contiguous + 1) contiguous = message.sequence;
  }
  return contiguous > 0 ? contiguous : undefined;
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
      if (message.serverId !== serverId || message.channelId !== channelId)
        return;
      const next = {
        ...current.current,
        messages: mergeChannelMessage(current.current.messages, message),
      };
      current.current = next;
      setState(next);
    },
    [channelId, serverId, scope],
  );
  const reconcileHistory = useCallback(
    (
      page: readonly ChannelMessage[],
      represented: readonly ChannelMessage[],
    ) => {
      const valid = page.filter(
        (message) =>
          message.serverId === serverId && message.channelId === channelId,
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
    reconcileHistory,
  };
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
    messages: list.state.messages.filter(
      (message) =>
        !list.state.retired.has(message.id) &&
        message.content !== null &&
        !message.deletedAt,
    ),
    receive: list.receive,
    reconcileHistory: list.reconcileHistory,
    representedMessages,
    markHistoryLoaded,
    getRecoveryCursor,
  };
}
