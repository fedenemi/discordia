import { vi } from 'vitest';

import { liveGateway } from '../lib/live/liveGateway';

/**
 * Capture what screens subscribe to on the tab's gateway so a test can deliver a
 * live event or a resync without a socket. Call inside the test or `beforeEach`;
 * `vi.restoreAllMocks()` undoes it.
 */
export function captureLiveGateway() {
  const events = new Map<string, Set<() => void>>();
  const resyncs = new Set<() => void>();
  vi.spyOn(liveGateway, 'onEvent').mockImplementation((event, handler) => {
    const handlers = events.get(event) ?? new Set();
    events.set(event, handlers.add(handler));
    return () => void handlers.delete(handler);
  });
  vi.spyOn(liveGateway, 'onResync').mockImplementation(handler => {
    resyncs.add(handler);
    return () => void resyncs.delete(handler);
  });
  return {
    emit: (event: string) => events.get(event)?.forEach(handler => handler()),
    resync: () => resyncs.forEach(handler => handler()),
  };
}
