import { StrictMode, createElement, type PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { vi } from 'vitest';
import {
  NotificationSessionProvider,
  useNotificationSession,
} from './notificationSession';
import type { UnreadAdapter } from './unread';
import { liveHarness, serverId, snapshot } from './unreadLive.test-support';

export async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
}

/** Exercise the real provider using its existing HTTP and live adapter ports. */
export async function start(
  ids = [serverId],
  adapter?: UnreadAdapter,
  strict = false,
) {
  const readServer = vi
    .fn<UnreadAdapter['readServer']>()
    .mockImplementation(async (id) => snapshot(id));
  const unreadAdapter = adapter ?? { readServer };
  const live = liveHarness();
  function wrapper({ children }: PropsWithChildren) {
    const provider = createElement(NotificationSessionProvider, {
      adapter: unreadAdapter,
      liveAdapter: live.adapter,
      children,
    });
    return strict ? createElement(StrictMode, null, provider) : provider;
  }
  const hook = renderHook(() => useNotificationSession(), { wrapper });
  await settle(() => hook.result.current.retainScopes(ids));
  async function boot() {
    await settle(() => {
      live.ready();
      live.heartbeat();
    });
  }
  return { ...hook, live, readServer, boot };
}
