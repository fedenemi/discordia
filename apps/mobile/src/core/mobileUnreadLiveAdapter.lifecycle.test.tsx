import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  NotificationSessionProvider,
  useNotificationSession,
  type NotificationSessionState,
  type UnreadAdapter,
  type ServerUnreadSnapshot,
} from '@discordia/shared';
import { MobileUnreadLifecycle } from './MobileUnreadLifecycle';
import { mobileUnreadLiveAdapter } from './mobileUnreadLiveAdapter';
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

const native = vi.hoisted(() => ({
  state: 'active',
  callbacks: new Set<(state: string) => void>(),
}));
vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test/api/v1' }),
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => '20000000-0000-4000-8000-000000000274',
}));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return native.state;
    },
    addEventListener: (_name: string, callback: (state: string) => void) => {
      native.callbacks.add(callback);
      return { remove: () => native.callbacks.delete(callback) };
    },
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const views: Root[] = [];
async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
}
function appState(state: string) {
  native.state = state;
  native.callbacks.forEach(callback => callback(state));
}

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  native.state = 'active';
  vi.stubGlobal('WebSocket', TestSocket);
  setActiveSession(session);
});
afterEach(async () => {
  await act(async () => {
    views.splice(0).forEach(view => view.unmount());
  });
  clearActiveSession();
  native.callbacks.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Android lifecycle with the real shared unread owner (DIS-274 T5 / AC2,5,6)', () => {
  it.each(['server recovery', 'missed delivery'])(
    'reconciles retained scopes on foreground after %s and rejects background callbacks',
    async cause => {
      const late = deferred<ServerUnreadSnapshot>();
      const foreground = deferred<ServerUnreadSnapshot>();
      let readsA = 0;
      const readServer = vi.fn<UnreadAdapter['readServer']>(id => {
        if (id === serverId) {
          readsA += 1;
          if (readsA === 2) return late.promise;
          if (readsA === 3) return foreground.promise;
          return Promise.resolve(snapshot(id, readsA > 3));
        }
        return Promise.resolve(snapshot(id));
      });
      const adapter = { readServer };
      let owner!: NotificationSessionState;
      function Probe() {
        const state = useNotificationSession();
        useLayoutEffect(() => {
          owner = state;
        }, [state]);
        return null;
      }
      const view = createRoot();
      views.push(view);
      await settle(() =>
        view.render(
          <NotificationSessionProvider
            adapter={adapter}
            liveAdapter={mobileUnreadLiveAdapter}>
            <MobileUnreadLifecycle />
            <Probe />
          </NotificationSessionProvider>,
        ),
      );
      await settle(() => owner.retainScopes([serverId, otherServerId]));
      const old = TestSocket.instances[0];
      await settle(() => {
        readySocket(old);
        heartbeatSocket(old, '1');
      });
      expect(owner.health).toBe('live');
      expect(readServer).toHaveBeenCalledTimes(2);
      await settle(() =>
        old.emit({
          type: 'notification.invalidate.v1',
          subscription_id: subscriptionId,
          server_id: serverId,
          delivery_seq: '1',
        }),
      );
      const preBackgroundCallback = old.onmessage;
      const signal = readServer.mock.calls[2][1];
      await settle(() => appState('background'));
      expect(old.close).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(true);
      await settle(() => {
        late.resolve(snapshot(serverId, true));
        preBackgroundCallback?.({
          data: JSON.stringify({
            type: 'notification.invalidate.v1',
            subscription_id: subscriptionId,
            server_id: serverId,
            delivery_seq: '2',
          }),
        } as MessageEvent);
        setActiveSession({ ...session, accessToken: 'dis-274-foreground-token' });
      });
      expect(owner.snapshots[serverId]).toEqual(snapshot());
      await act(async () => vi.advanceTimersByTimeAsync(60000));
      expect(readServer).toHaveBeenCalledTimes(3);
      expect(TestSocket.instances).toHaveLength(1);
      await settle(() => appState('active'));
      expect(TestSocket.instances).toHaveLength(2);
      const current = TestSocket.instances[1];
      expect(current.options?.headers.Authorization).toBe(
        'Bearer dis-274-foreground-token',
      );
      expect(readServer).toHaveBeenCalledTimes(3);
      const currentSubscription = '30000000-0000-4000-8000-000000000002';
      await settle(() => {
        readySocket(current, currentSubscription);
        heartbeatSocket(current, '1', '0', currentSubscription);
      });
      expect(current.commands('notification.subscribe.v1')[0].server_ids).toEqual(
        expect.arrayContaining([serverId, otherServerId]),
      );
      expect(readsA).toBe(3);
      const responses = finiteSocketResyncResponder(current, '1');
      await settle(() => {
        if (cause === 'server recovery')
          current.emit({
            type: 'notification.recovery_required.v1',
            subscription_id: currentSubscription,
            server_ids: [serverId],
            reason: 'source_gap',
            delivery_seq: '1',
          });
        else heartbeatSocket(current, '2', '1', currentSubscription);
      });
      await settle();
      const expectedResync = cause === 'server recovery' ? 0 : 1;
      const delivery = cause === 'server recovery' ? '1' : '2';
      expect(current.commands('notification.resync.v1')).toHaveLength(expectedResync);
      expect(responses).toHaveLength(expectedResync);
      expect(current.commands('notification.ack.v1')).toContainEqual(
        expect.objectContaining({
          subscription_id: currentSubscription,
          delivery_seq: delivery,
        }),
      );
      expect(owner.snapshots[serverId]).toEqual(snapshot());
      await settle(() => foreground.resolve(snapshot()));
      const healthyCheckpoint = cause === 'server recovery' ? '2' : '3';
      await settle(() =>
        heartbeatSocket(current, healthyCheckpoint, delivery, currentSubscription),
      );
      expect(owner.snapshots[serverId]).toEqual(snapshot(serverId, true));
      expect(owner.health).toBe('live');
      expect(readsA).toBe(4);
      const reads = readServer.mock.calls.length;
      readServer.mockImplementation(async id => snapshot(id));
      await settle(() =>
        current.emit({
          type: 'notification.invalidate.v1',
          subscription_id: currentSubscription,
          server_id: serverId,
          delivery_seq: String(BigInt(delivery) + 1n),
        }),
      );
      expect(readServer).toHaveBeenCalledTimes(reads + 1);
      expect(owner.snapshots[serverId]).toEqual(snapshot());
      expect(current.commands('notification.resync.v1')).toHaveLength(expectedResync);
      await settle(() => view.unmount());
      views.splice(views.indexOf(view), 1);
      expect(native.callbacks.size).toBe(0);
      expect(current.close).toHaveBeenCalledTimes(1);
    },
  );
});
