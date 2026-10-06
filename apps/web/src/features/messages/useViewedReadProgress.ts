import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import {
  unreadErrorMessage,
  useOptionalNotificationSession,
  type ChannelMessage,
  type UnreadAdapter,
} from '@discordia/shared';

type Args = Readonly<{
  serverId: string;
  channelId: string;
  messages: readonly ChannelMessage[];
  contiguousSequence?: number;
  adapter?: UnreadAdapter;
}>;

/** A partially visible last line is too weak a read signal. The cursor also
 * excludes later live events until every intervening sequence has arrived.
 */
function highestVisibleSequence(list: HTMLDivElement, contiguous: number) {
  const bounds = list.getBoundingClientRect();
  const top = Math.max(bounds.top, 0);
  const bottom = Math.min(bounds.bottom, window.innerHeight);
  if (bottom <= top) return 0;
  let highest = 0;
  for (const article of list.querySelectorAll<HTMLElement>('[data-sequence]')) {
    const sequence = Number(article.dataset.sequence);
    if (sequence > contiguous) continue;
    const rect = article.getBoundingClientRect();
    const visibleHeight =
      Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
    if (visibleHeight >= Math.min(rect.height, 24)) {
      highest = Math.max(highest, sequence);
    }
  }
  return highest;
}

/** Observe only messages rendered inside the active browser viewport.
 * Initial history is scrolled to its latest page before the first observation.
 */
function useVisibleSequence(
  messages: readonly ChannelMessage[],
  contiguous?: number,
) {
  const listRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  const [visible, setVisible] = useState(0);
  const observe = useCallback(() => {
    if (
      !listRef.current ||
      !contiguous ||
      document.visibilityState !== 'visible' ||
      !document.hasFocus()
    )
      return;
    const highest = highestVisibleSequence(listRef.current, contiguous);
    if (highest > 0) setVisible((previous) => Math.max(previous, highest));
  }, [contiguous]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !contiguous) return;
    if (!initialized.current) {
      list.scrollTop = list.scrollHeight;
      initialized.current = true;
    }
    observe();
  }, [messages, contiguous, observe]);

  useEffect(() => {
    const list = listRef.current;
    list?.addEventListener('scroll', observe);
    document.addEventListener('visibilitychange', observe);
    window.addEventListener('focus', observe);
    window.addEventListener('resize', observe);
    return () => {
      list?.removeEventListener('scroll', observe);
      document.removeEventListener('visibilitychange', observe);
      window.removeEventListener('focus', observe);
      window.removeEventListener('resize', observe);
    };
  }, [observe]);
  return { listRef, visible };
}

type MarkReadState = Readonly<{
  request: MutableRefObject<AbortController | null>;
  acknowledged: number;
  failed: number;
  setAcknowledged: Dispatch<SetStateAction<number>>;
  setFailed: Dispatch<SetStateAction<number>>;
  setError: Dispatch<SetStateAction<string>>;
  setRetryCount: Dispatch<SetStateAction<number>>;
  invalidate?: (serverId: string) => void;
}>;

/**
 * A successful viewed-through write invalidates the server snapshot so unread
 * badges reconcile from authoritative state. A failed boundary is not retried
 * automatically, though a later visible boundary may proceed; unmount aborts the
 * request and discards its late result.
 */
function submitReadMutation(
  perform: () => Promise<number>,
  boundary: number,
  controller: AbortController,
  serverId: string,
  state: MarkReadState,
) {
  state.setError('');
  void perform()
    .then((sequence) => {
      if (!controller.signal.aborted) {
        state.setAcknowledged((old) => Math.max(old, sequence));
        state.invalidate?.(serverId);
      }
    })
    .catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        state.setFailed(boundary);
        state.setError(unreadErrorMessage(failure));
      }
    })
    .finally(() => {
      if (state.request.current === controller) state.request.current = null;
      if (!controller.signal.aborted) state.setRetryCount((count) => count + 1);
    });
}

function startVisibleReadMutation(
  args: Args,
  visible: number,
  state: MarkReadState,
) {
  if (
    !args.adapter?.markChannel ||
    state.request.current ||
    visible <= state.acknowledged ||
    visible <= state.failed
  )
    return;
  const controller = new AbortController();
  state.request.current = controller;
  submitReadMutation(
    () =>
      args.adapter!.markChannel!(
        args.serverId,
        args.channelId,
        visible,
        controller.signal,
      ),
    visible,
    controller,
    args.serverId,
    state,
  );
}

function useMarkRead(args: Args, visible: number) {
  const notificationSession = useOptionalNotificationSession();
  const invalidate = notificationSession?.invalidate;
  const controller = useRef<AbortController | null>(null);
  const [acknowledged, setAcknowledged] = useState(0);
  const [failed, setFailed] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const [error, setError] = useState('');
  // Abort on unmount so a detached channel cannot publish mutation results.
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    startVisibleReadMutation(args, visible, {
      request: controller,
      acknowledged,
      failed,
      setAcknowledged,
      setFailed,
      setError,
      setRetryCount,
      invalidate,
    });
  }, [
    args.adapter,
    args.serverId,
    args.channelId,
    invalidate,
    visible,
    acknowledged,
    failed,
    retryCount,
  ]);
  const retry = useCallback(() => {
    setFailed(0);
    setRetryCount((count) => count + 1);
  }, []);
  return { error, retry };
}

/** Web proposes a visible, gap-free boundary; Notifications owns the durable
 * update and authorization. An inactive tab cannot claim a new observation.
 */
export function useViewedReadProgress(args: Args) {
  const { listRef, visible } = useVisibleSequence(
    args.messages,
    args.contiguousSequence,
  );
  return { listRef, ...useMarkRead(args, visible) };
}
