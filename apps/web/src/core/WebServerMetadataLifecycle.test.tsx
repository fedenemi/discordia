import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';
import {
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  useServerMetadataScopes,
  setActiveSession,
  clearActiveSession,
} from '@discordia/shared';
import { mockServersAdapter } from '../../../../packages/shared/src/servers/mockServersAdapter';
import {
  session,
  serverId,
} from '../../../../packages/shared/src/notifications/unreadLive.test-support';
import { WebServerMetadataLifecycle } from './WebServerMetadataLifecycle';
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});
it('keeps the feed open while the tab is hidden and reads nothing when it is shown or focused', async () => {
  setActiveSession(session);
  const detail = {
    id: serverId,
    name: 'Group',
    settingsVersion: '7',
    ownerMembershipId: session.identity.userId,
    orderVersion: '1',
    channels: [],
    categories: [],
  };
  const signals: AbortSignal[] = [];
  const open = vi.fn().mockResolvedValue(detail);
  const adapter = {
    ...mockServersAdapter,
    open,
    settingsLive: {
      connect: (
        _ids: readonly string[],
        _listener: unknown,
        signal: AbortSignal,
      ) => {
        signals.push(signal);
      },
    },
  };
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ServerMetadataSessionProvider adapter={adapter}>
        <WebServerMetadataLifecycle />
        {children}
      </ServerMetadataSessionProvider>
    );
  }
  const h = renderHook(
    () => {
      useServerMetadataScopes([serverId]);
      return useServerMetadataSession();
    },
    { wrapper: Wrapper },
  );
  act(() => h.result.current.coordinator!.observe(detail));
  expect(signals).toHaveLength(1);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(signals[0].aborted).toBe(false);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(signals).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
  h.unmount();
  expect(signals.at(-1)!.aborted).toBe(true);
});
