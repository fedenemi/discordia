import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type LayoutChangeEvent } from 'react-native';
import { unreadErrorMessage, type UnreadAdapter } from '@discordia/shared';

type MessageLayout = { y: number; height: number };
type Args = Readonly<{
  serverId: string;
  channelId: string;
  contiguousSequence?: number;
  adapter?: UnreadAdapter;
}>;

function highestVisible(
  layouts: Map<number, MessageLayout>,
  top: number,
  bottom: number,
  cap: number,
) {
  let highest = 0;
  for (const [sequence, layout] of layouts) {
    if (sequence > cap) continue;
    const overlap = Math.min(layout.y + layout.height, bottom) - Math.max(layout.y, top);
    if (overlap >= Math.min(layout.height, 24)) highest = Math.max(highest, sequence);
  }
  return highest;
}

/** Native layouts and scroll position identify messages actually shown while
 * the app is active. The shared history cursor caps later, out-of-order events.
 */
function useVisibleSequence(cap?: number) {
  const layouts = useRef(new Map<number, MessageLayout>());
  const listY = useRef(0);
  const scrollY = useRef(0);
  const viewportHeight = useRef(0);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [visible, setVisible] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next =>
      setActive(next === 'active'),
    );
    return () => subscription.remove();
  }, []);
  const observe = useCallback(() => {
    if (!active || !cap || viewportHeight.current === 0) return;
    const top = scrollY.current - listY.current;
    const highest = highestVisible(
      layouts.current,
      top,
      top + viewportHeight.current,
      cap,
    );
    if (highest > 0) setVisible(previous => Math.max(previous, highest));
  }, [active, cap]);
  useEffect(() => {
    observe();
  }, [observe]);
  return {
    active,
    visible,
    onViewportLayout: (event: LayoutChangeEvent) => {
      viewportHeight.current = event.nativeEvent.layout.height;
      observe();
    },
    onScroll: (y: number) => {
      scrollY.current = y;
      observe();
    },
    onListLayout: (event: LayoutChangeEvent) => {
      listY.current = event.nativeEvent.layout.y;
      observe();
    },
    onMessageLayout: (sequence: number, event: LayoutChangeEvent) => {
      layouts.current.set(sequence, event.nativeEvent.layout);
      observe();
    },
  };
}

/** A failed write stays visible until manual retry. A later viewed boundary
 * may still advance safely; Notifications owns authorization and stored state.
 */
function useMarkRead(args: Args, visible: number, active: boolean) {
  const [acknowledged, setAcknowledged] = useState(0);
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (
      !active ||
      !args.adapter?.markChannel ||
      request.current ||
      visible <= acknowledged ||
      visible <= failed
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    void args.adapter
      .markChannel(args.serverId, args.channelId, visible, controller.signal)
      .then(sequence => {
        if (!controller.signal.aborted) setAcknowledged(old => Math.max(old, sequence));
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setFailed(visible);
          setError(unreadErrorMessage(failure));
        }
      })
      .finally(() => {
        if (request.current === controller) request.current = null;
      });
  }, [
    active,
    args.adapter,
    args.serverId,
    args.channelId,
    visible,
    acknowledged,
    failed,
  ]);
  return {
    error,
    retry: () => {
      setFailed(0);
    },
  };
}

export function useViewedReadProgress(args: Args) {
  const observation = useVisibleSequence(args.contiguousSequence);
  const progress = useMarkRead(args, observation.visible, observation.active);
  return { ...observation, ...progress };
}
