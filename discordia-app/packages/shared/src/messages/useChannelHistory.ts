import { useEffect, useRef, useState } from 'react';
import {
  channelMessagesErrorMessage,
  type ChannelConnectionStatus,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesConnection,
  type ChannelHistoryPage,
} from './channelMessages';

type HistoryState = Readonly<{
  destination: string;
  initialized: boolean;
  loading: boolean;
  error: string;
  connection?: ChannelMessagesConnection;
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
  representedMessages: () => readonly ChannelMessage[];
  representedOnAdmission: () => readonly ChannelMessage[];
  reconcileHistory: (
    page: readonly ChannelMessage[],
    represented: readonly ChannelMessage[],
  ) => void;
};

function emptyHistory(destination: string): HistoryState {
  return { destination, initialized: false, loading: false, error: '' };
}

/**
 * Creation replay cannot recover edits at or before subscribe.after. Refresh
 * the represented range, one bounded page at a time, after every admission.
 * A declining cursor is required to prevent malformed adapters from looping.
 */
async function readRepresentedHistory(
  args: HistoryArgs,
  signal: AbortSignal,
  represented: readonly ChannelMessage[],
) {
  const messages: ChannelMessage[] = [];
  const oldest = represented[0]?.sequence;
  let before: number | undefined;
  let page: ChannelHistoryPage;
  do {
    page = await args.adapter.loadHistory!({
      serverId: args.serverId,
      channelId: args.channelId,
      signal,
      ...(before !== undefined ? { before } : {}),
    });
    if (signal.aborted) throw new Error('History read cancelled');
    messages.push(...page.messages);
    if (
      page.nextCursor !== undefined &&
      before !== undefined &&
      page.nextCursor >= before
    ) {
      throw new Error('History cursor did not advance');
    }
    before = page.nextCursor;
  } while (oldest !== undefined && before !== undefined && before > oldest);
  return { messages, nextCursor: page.nextCursor, represented };
}

/** Refresh after admission, discarding aborted snapshots and preserving live revisions. */
function useRecentHistory(
  args: HistoryArgs,
  history: HistoryState,
  opened: ChannelMessagesConnection | undefined,
  retry: number,
  previousRead: { current: AbortController | undefined },
  setStored: React.Dispatch<React.SetStateAction<HistoryState>>,
) {
  const previousAdmission = useRef<ChannelMessagesConnection | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!opened || !args.adapter.loadHistory) return;
    const represented =
      previousAdmission.current === opened
        ? args.representedMessages()
        : args.representedOnAdmission();
    previousAdmission.current = opened;
    const controller = new AbortController();
    previousRead.current?.abort();
    previousRead.current = undefined;
    void refreshHistory(
      args,
      opened,
      controller,
      history.initialized,
      represented,
      setStored,
    );
    return () => {
      controller.abort();
      previousRead.current?.abort();
    };
    // Only admission/retry changes start a read; updating pagination does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    args.adapter,
    args.channelId,
    args.destination,
    args.serverId,
    opened,
    retry,
  ]);
}

async function refreshHistory(
  args: HistoryArgs,
  opened: ChannelMessagesConnection,
  controller: AbortController,
  initialized: boolean,
  represented: readonly ChannelMessage[],
  setStored: React.Dispatch<React.SetStateAction<HistoryState>>,
) {
  const isCurrent = () =>
    !controller.signal.aborted && args.connection.current === opened;
  setStored((current) => ({
    ...current,
    destination: args.destination,
    loading: true,
    error: '',
    connection: undefined,
  }));
  try {
    const page = await readRepresentedHistory(
      args,
      controller.signal,
      represented,
    );
    if (!isCurrent()) return;
    args.reconcileHistory(page.messages, page.represented);
    if (!initialized)
      args.markHistoryLoaded(
        page.messages.slice().sort((a, b) => a.sequence - b.sequence),
      );
    setStored({
      destination: args.destination,
      connection: opened,
      initialized: true,
      loading: false,
      error: '',
      cursor: page.nextCursor,
    });
  } catch (failure) {
    if (isCurrent())
      setStored((current) => ({
        ...current,
        loading: false,
        error: channelMessagesErrorMessage(failure),
      }));
  }
}

function createOlderHistoryLoader(
  args: HistoryArgs,
  history: HistoryState,
  opened: ChannelMessagesConnection | undefined,
  historyReady: boolean,
  previousRead: { current: AbortController | undefined },
  destinationRef: { current: string },
  setStored: React.Dispatch<React.SetStateAction<HistoryState>>,
) {
  return async () => {
    if (
      previousRead.current ||
      !historyReady ||
      history.loading ||
      history.cursor === undefined
    )
      return;
    const read = args.adapter.loadHistory;
    if (!read || !opened) return;
    const controller = new AbortController();
    previousRead.current = controller;
    const isCurrent = () =>
      !controller.signal.aborted &&
      destinationRef.current === args.destination &&
      args.connection.current === opened;
    setStored({ ...history, loading: true, error: '' });
    try {
      const page = await read({
        serverId: args.serverId,
        channelId: args.channelId,
        before: history.cursor,
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      page.messages.forEach(args.receive);
      const cursor = page.nextCursor;
      setStored({ ...history, loading: false, error: '', cursor });
    } catch (failure) {
      if (isCurrent())
        setStored({
          ...history,
          loading: false,
          error: channelMessagesErrorMessage(failure),
        });
    } finally {
      if (previousRead.current === controller) previousRead.current = undefined;
    }
  };
}
/** History readiness is tied to the currently admitted connection, never an old snapshot. */
export function useChannelHistory(args: HistoryArgs) {
  const [stored, setStored] = useState<HistoryState>(() =>
    emptyHistory(args.destination),
  );
  const [retry, setRetry] = useState(0);
  const history =
    stored.destination === args.destination
      ? stored
      : emptyHistory(args.destination);
  const destinationRef = useRef(args.destination);
  destinationRef.current = args.destination;
  const previousRead = useRef<AbortController | undefined>(undefined);
  const opened =
    args.status === 'connected' ? args.connection.current : undefined;
  useRecentHistory(args, history, opened, retry, previousRead, setStored);
  const historyReady =
    history.initialized && history.connection === opened && Boolean(opened);
  const loadPrevious = createOlderHistoryLoader(
    args,
    history,
    opened,
    historyReady,
    previousRead,
    destinationRef,
    setStored,
  );
  function retryHistory() {
    if (historyReady) void loadPrevious();
    else setRetry((value) => value + 1);
  }
  return {
    loadingHistory: Boolean(opened) && history.loading,
    historyError: history.error,
    hasPrevious: history.cursor !== undefined,
    historyReady,
    loadPrevious,
    retryHistory,
    refreshHistory: () => {
      setStored((value) => ({ ...value, connection: undefined }));
      setRetry((value) => value + 1);
    },
  };
}
