import type { LiveDispatch, LiveGateway, LiveResync } from './liveGateway';

/**
 * An in-memory session socket for hook tests: `emit` delivers one dispatch and
 * `resync` asks every subscriber to re-read, exactly as the real gateway does
 * after reconnecting. No socket, timer or network is involved.
 */
export function fakeLiveGateway() {
  const events = new Map<string, Set<(dispatch: LiveDispatch) => void>>();
  const resyncs = new Set<(resync: LiveResync) => void>();
  const gateway = {
    start: () => () => undefined,
    status: () => 'live',
    onStatus: () => () => undefined,
    onEvent(event: string, handler: (dispatch: LiveDispatch) => void) {
      const handlers = events.get(event) ?? new Set();
      events.set(event, handlers.add(handler));
      return () => handlers.delete(handler);
    },
    onResync(handler: (resync: LiveResync) => void) {
      resyncs.add(handler);
      return () => resyncs.delete(handler);
    },
  } as unknown as LiveGateway;
  return {
    gateway,
    emit: (
      event: string,
      data: Record<string, unknown> = {},
      serverId?: string,
    ) =>
      events
        .get(event)
        ?.forEach((handler) =>
          handler({ event, data, serverId } as LiveDispatch),
        ),
    resync: () =>
      resyncs.forEach((handler) => handler({ all: true } as LiveResync)),
  };
}
