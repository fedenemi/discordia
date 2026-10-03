import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AppState, type LayoutChangeEvent } from 'react-native';
import {
  unreadErrorMessage,
  useOptionalNotificationSession,
  type UnreadAdapter,
} from '@discordia/shared';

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

type MarkReadState = Readonly<{
  request: MutableRefObject<AbortController | null>;
  active: boolean;
  acknowledged: number;
  failed: number;
  setAcknowledged: Dispatch<SetStateAction<number>>;
  setFailed: Dispatch<SetStateAction<number>>;
  setError: Dispatch<SetStateAction<string>>;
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
    .then(sequence => {
      if (!controller.signal.aborted) {
        state.setAcknowledged(old => Math.max(old, sequence));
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
    });
}

function startVisibleReadMutation(args: Args, visible: number, state: MarkReadState) {
  if (
    !state.active ||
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

function useMarkRead(args: Args, visible: number, active: boolean) {
  const notificationSession = useOptionalNotificationSession();
  const invalidate = notificationSession?.invalidate;
  const [acknowledged, setAcknowledged] = useState(0);
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  // Abort on unmount so a detached channel cannot publish mutation results.
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    startVisibleReadMutation(args, visible, {
      request,
      active,
      acknowledged,
      failed,
      setAcknowledged,
      setFailed,
      setError,
      invalidate,
    });
  }, [
    active,
    args.adapter,
    args.serverId,
    args.channelId,
    invalidate,
    visible,
    acknowledged,
    failed,
    args,
  ]);
  const retry = useCallback(() => setFailed(0), []);
  return { error, retry };
}

export function useViewedReadProgress(args: Args) {
  const observation = useVisibleSequence(args.contiguousSequence);
  const progress = useMarkRead(args, observation.visible, observation.active);
  return { ...observation, ...progress };
}
