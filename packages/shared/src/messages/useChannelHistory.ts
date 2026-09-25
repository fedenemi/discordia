import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  channelMessagesErrorMessage,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
} from './channelMessages';

type HistoryState = Readonly<{
  destination: string;
  initialized: boolean;
  loading: boolean;
  error: string;
  cursor?: number;
}>;

type HistoryArgs = {
  serverId: string;
  channelId: string;
  destination: string;
  adapter: ChannelMessagesAdapter;
  status: ChannelConnectionStatus;
  connection: { current: ChannelMessagesConnection | undefined };
  receive: (message: ChannelMessage) => void;
  markHistoryLoaded: (page: readonly ChannelMessage[]) => void;
};

type ReadHistory = NonNullable<ChannelMessagesAdapter['loadHistory']>;

type SetHistory = Dispatch<SetStateAction<HistoryState>>;

function emptyHistory(destination: string): HistoryState {
  return { destination, initialized: false, loading: false, error: '' };
}

async function fetchRecentHistory(
  args: HistoryArgs,
  readHistory: ReadHistory,
  opened: ChannelMessagesConnection,
  isActive: () => boolean,
  setStored: SetHistory,
) {
  try {
    const page = await readHistory({
      serverId: args.serverId,
      channelId: args.channelId,
    });
    if (!isActive() || args.connection.current !== opened) return;
    page.messages.forEach(args.receive);
    args.markHistoryLoaded(page.messages);
    setStored({
      destination: args.destination,
      initialized: true,
      loading: false,
      error: '',
      cursor: page.nextCursor,
    });
  } catch (failure) {
    if (!isActive() || args.connection.current !== opened) return;
    setStored({
      destination: args.destination,
      initialized: false,
      loading: false,
      error: channelMessagesErrorMessage(failure),
    });
  }
}

function useInitialHistory(
  args: HistoryArgs,
  history: HistoryState,
  retry: number,
  setStored: SetHistory,
) {
  useEffect(() => {
    if (args.status === 'connected') return;
    setStored((current) =>
      current.destination === args.destination && current.loading
        ? { ...current, loading: false }
        : current,
    );
  }, [args.destination, args.status, setStored]);

  useEffect(() => {
    if (args.status !== 'connected' || history.initialized) return;
    const readHistory = args.adapter.loadHistory;
    if (!readHistory) return;
    const opened = args.connection.current;
    if (!opened) return;
    let active = true;
    setStored({ ...history, loading: true, error: '' });
    void fetchRecentHistory(args, readHistory, opened, () => active, setStored);
    return () => {
      active = false;
    };
  }, [
    args.adapter,
    args.channelId,
    args.connection,
    args.destination,
    args.markHistoryLoaded,
    args.receive,
    args.serverId,
    args.status,
    history.initialized,
    retry,
    setStored,
  ]);
}

function useOlderHistory(
  args: HistoryArgs,
  history: HistoryState,
  destinationRef: { current: string },
  setStored: SetHistory,
) {
  return async () => {
    if (history.loading || history.cursor === undefined) return;
    const readHistory = args.adapter.loadHistory;
    if (!readHistory) return;
    const opened = args.connection.current;
    if (!opened || args.status !== 'connected') return;
    const destination = args.destination;
    const isCurrent = () =>
      destinationRef.current === destination &&
      args.connection.current === opened;
    setStored({ ...history, loading: true, error: '' });
    try {
      const page = await readHistory({
        serverId: args.serverId,
        channelId: args.channelId,
        before: history.cursor,
      });
      if (!isCurrent()) return;
      page.messages.forEach(args.receive);
      setStored({
        destination,
        initialized: true,
        loading: false,
        error: '',
        cursor: page.nextCursor,
      });
    } catch (failure) {
      if (!isCurrent()) return;
      setStored({
        ...history,
        loading: false,
        error: channelMessagesErrorMessage(failure),
      });
    }
  };
}

/**
 * Read durable history only after live subscription. This closes the interval
 * between an HTTP snapshot and live delivery; the caller merges duplicates.
 * A failed first page cannot establish a safe reconnect cursor.
 */
export function useChannelHistory(args: HistoryArgs) {
  const [stored, setStored] = useState<HistoryState>(() =>
    emptyHistory(args.destination),
  );
  const [retry, setRetry] = useState(0);
  const destinationRef = useRef(args.destination);
  destinationRef.current = args.destination;
  const history =
    stored.destination === args.destination
      ? stored
      : emptyHistory(args.destination);

  useInitialHistory(args, history, retry, setStored);
  const loadPrevious = useOlderHistory(
    args,
    history,
    destinationRef,
    setStored,
  );
  function retryHistory() {
    if (history.initialized) void loadPrevious();
    else setRetry((value) => value + 1);
  }

  return {
    loadingHistory: history.loading,
    historyError: history.error,
    hasPrevious: history.cursor !== undefined,
    historyReady: history.initialized,
    loadPrevious,
    retryHistory,
  };
}
