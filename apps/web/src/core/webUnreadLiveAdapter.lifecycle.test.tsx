import type { PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  NotificationSessionProvider,
  useNotificationSession,
  type UnreadAdapter,
  type ServerUnreadSnapshot,
} from '@discordia/shared';
import { WebUnreadLifecycle } from './WebUnreadLifecycle';
import { createWebUnreadLiveAdapter } from './webUnreadLiveAdapter';
import { settle } from '../../../../packages/shared/src/notifications/notificationSession.test-support';
import {
  TestSocket,
  deferred,
  finiteSocketResyncResponder,
  heartbeatSocket,
  readySocket,
  otherServerId,
  serverId,
  session,
  snapshot,
  subscriptionId,
} from '../../../../packages/shared/src/notifications/unreadLive.test-support';

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('browser lifecycle with the real shared unread owner (DIS-274 T5 / AC2,5,6)', () => {
  it('converges after a resync response and keeps healthy focus/visibility idle', async () => {
    const recovery = deferred<ServerUnreadSnapshot>();
    let changed = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) =>
      changed && id === serverId
        ? recovery.promise
        : Promise.resolve(snapshot(id)),
    );
    const liveAdapter = createWebUnreadLiveAdapter(
      'https://gateway.test/api/v1',
    );
    const adapter = { readServer };
    function Wrapper({ children }: PropsWithChildren) {
      return (
        <NotificationSessionProvider
          adapter={adapter}
          liveAdapter={liveAdapter}
        >
          <WebUnreadLifecycle />
          {children}
        </NotificationSessionProvider>
      );
    }
    const h = renderHook(() => useNotificationSession(), { wrapper: Wrapper });
    await settle(() =>
      h.result.current.retainScopes([serverId, otherServerId]),
    );
    const socket = TestSocket.instances[0];
    await settle(() => {
      readySocket(socket);
      heartbeatSocket(socket, '1');
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    const responses = finiteSocketResyncResponder(socket, '1');
    changed = true;
    await settle(() => heartbeatSocket(socket, '2', '1'));
    await settle();
    expect(socket.commands('notification.resync.v1')).toHaveLength(1);
    expect(responses).toHaveLength(1);
    expect(socket.commands('notification.ack.v1')).toContainEqual(
      expect.objectContaining({
        subscription_id: subscriptionId,
        delivery_seq: '2',
      }),
    );
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    await settle(() => recovery.resolve(snapshot(serverId, true)));
    await settle(() => heartbeatSocket(socket, '3', '2'));
    expect(h.result.current.health).toBe('live');
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    const reads = readServer.mock.calls.length;
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    for (let checkpoint = 4; checkpoint <= 19; checkpoint += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => {
        heartbeatSocket(socket, String(checkpoint), '2');
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    expect(readServer).toHaveBeenCalledTimes(reads);
    expect(socket.commands('notification.resync.v1')).toHaveLength(1);
    readServer.mockImplementation(async (id) => snapshot(id));
    await settle(() =>
      socket.emit({
        type: 'notification.invalidate.v1',
        subscription_id: subscriptionId,
        server_id: serverId,
        delivery_seq: '3',
      }),
    );
    expect(readServer).toHaveBeenCalledTimes(reads + 1);
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
  });
});
