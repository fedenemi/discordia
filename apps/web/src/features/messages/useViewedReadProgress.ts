import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  unreadErrorMessage,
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

/** Do not retry a failed write automatically. The failed boundary stays visible
 * until the person retries, while later visible arrivals may propose new progress.
 */
function useMarkRead(args: Args, visible: number) {
  const controller = useRef<AbortController | null>(null);
  const [acknowledged, setAcknowledged] = useState(0);
  const [failed, setFailed] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (
      !args.adapter?.markChannel ||
      controller.current ||
      visible <= acknowledged ||
      visible <= failed
    )
      return;
    const next = new AbortController();
    controller.current = next;
    setError('');
    void args.adapter
      .markChannel(args.serverId, args.channelId, visible, next.signal)
      .then((sequence) => {
        if (!next.signal.aborted)
          setAcknowledged((old) => Math.max(old, sequence));
      })
      .catch((failure: unknown) => {
        if (!next.signal.aborted) {
          setFailed(visible);
          setError(unreadErrorMessage(failure));
        }
      })
      .finally(() => {
        if (controller.current === next) controller.current = null;
        if (!next.signal.aborted) setRetryCount((count) => count + 1);
      });
  }, [
    args.adapter,
    args.serverId,
    args.channelId,
    visible,
    acknowledged,
    failed,
    retryCount,
  ]);
  return {
    error,
    retry: () => {
      setFailed(0);
      setRetryCount((count) => count + 1);
    },
  };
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
