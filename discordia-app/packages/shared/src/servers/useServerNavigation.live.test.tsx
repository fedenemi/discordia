import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import type {
  LiveDispatch,
  LiveGateway,
  LiveResync,
} from '../live/liveGateway';
import { session } from '../notifications/unreadLive.test-support';
import { useServerDetail } from './hooks';
import { mockServersAdapter } from './mockServersAdapter';
import type { ServerDetail } from './servers';

const serverId = '10000000-0000-4000-8000-000000000001';
const tree: ServerDetail = {
  id: serverId,
  name: 'Community',
  ownerMembershipId: '00000000-0000-4000-8000-000000000001',
  orderVersion: '1',
  categories: [],
  channels: [
    { id: 'text', name: 'general', kind: 'text', position: 0, version: 1 },
  ],
};

function harness() {
  const events = new Map<string, Set<(dispatch: LiveDispatch) => void>>();
  const resyncs = new Set<(resync: LiveResync) => void>();
  const gateway: LiveGateway = {
    start: () => () => undefined,
    status: () => 'ready',
    onStatus: () => () => undefined,
    onEvent(event, handler) {
      const handlers = events.get(event) ?? new Set();
      events.set(event, handlers.add(handler));
      return () => void handlers.delete(handler);
    },
    onResync(handler) {
      resyncs.add(handler);
      return () => void resyncs.delete(handler);
    },
  };
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn(async () => tree),
    navigationLive: undefined,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LiveGatewayProvider gateway={gateway}>{children}</LiveGatewayProvider>
  );
  const hook = renderHook(() => useServerDetail(serverId, adapter), {
    wrapper,
  });
  const emit = (dispatch: LiveDispatch) =>
    events.get(dispatch.event)?.forEach((handler) => handler(dispatch));
  const changed = (server = serverId) =>
    emit({
      event: 'server.navigation.changed',
      serverId: server,
      data: { order_version: '2' },
    });
  const muteUpdated = (userId: string, server = serverId) =>
    emit({
      event: 'server.member.mute_updated',
      serverId: server,
      data: { user_id: userId, restricted: true },
    });
  return {
    adapter,
    hook,
    changed,
    muteUpdated,
    resync: (scope: LiveResync) => resyncs.forEach((h) => h(scope)),
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('re-reads its own tree once per navigation event for this server only', async () => {
  const h = harness();
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(1);
  const renamed = {
    ...tree,
    channels: [{ ...tree.channels[0]!, name: 'anuncios' }],
  };
  h.adapter.open.mockResolvedValue(renamed);
  act(() => h.changed('20000000-0000-4000-8000-000000000002'));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(1);
  act(() => h.changed());
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(2);
  expect(h.hook.result.current.data?.channels[0]?.name).toBe('anuncios');
  expect(h.hook.result.current.stale).toBe(false);
});

it('coalesces a burst of events and re-reads on a resync', async () => {
  const h = harness();
  await flush();
  act(() => {
    h.changed();
    h.changed();
    h.changed();
  });
  await flush();
  await flush();
  expect(h.adapter.open.mock.calls.length).toBeLessThanOrEqual(3);
  const before = h.adapter.open.mock.calls.length;
  act(() => h.resync({ serverId: '20000000-0000-4000-8000-000000000002' }));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(before);
  act(() => h.resync({}));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(before + 1);
});

it('re-reads its send hints on its own mute event only', async () => {
  const h = harness();
  await flush();
  const muted = {
    ...tree,
    muteExpiresAt: '2099-01-01T00:00:00Z',
    channels: [{ ...tree.channels[0]!, canSendMessages: false }],
  };
  h.adapter.open.mockResolvedValue(muted);
  act(() => h.muteUpdated('12000000-0000-4000-8000-000000000099'));
  act(() =>
    h.muteUpdated(
      session.identity.userId,
      '20000000-0000-4000-8000-000000000002',
    ),
  );
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(1);
  act(() => h.muteUpdated(session.identity.userId));
  await flush();
  expect(h.adapter.open).toHaveBeenCalledTimes(2);
  expect(h.hook.result.current.data).toMatchObject(muted);
});
