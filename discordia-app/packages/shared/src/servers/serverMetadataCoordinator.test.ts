import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
  otherServerId,
} from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { ServerMetadataCoordinator } from './serverMetadataCoordinator';
import { ServerError, type ServerDetail } from './servers';
import type { SettingsLiveListener } from './settingsLive';

const owners: ServerMetadataCoordinator[] = [];
const detail = (
  id = serverId,
  version = '7',
  name = 'Group',
): ServerDetail => ({
  id,
  name,
  settingsVersion: version,
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  channels: [],
  categories: [],
  canManageServerSettings: true,
});
function harness() {
  const open = vi.fn().mockResolvedValue(detail());
  const connections: {
    ids: readonly string[];
    listener: SettingsLiveListener;
    signal: AbortSignal;
  }[] = [];
  const connect = vi.fn(
    (
      ids: readonly string[],
      listener: SettingsLiveListener,
      signal: AbortSignal,
    ) => {
      connections.push({ ids, listener, signal });
    },
  );
  const owner = new ServerMetadataCoordinator({
    ...mockServersAdapter,
    open,
    settingsLive: { connect },
  });
  owners.push(owner);
  owner.mount();
  const watch = (ids = [serverId]) => {
    ids.forEach((id) => owner.observe(detail(id)));
    return owner.retain(ids);
  };
  return { owner, open, connections, watch, latest: () => connections.at(-1)! };
}
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  owners.splice(0).forEach((owner) => owner.dispose());
  clearActiveSession();
  vi.useRealTimers();
});

it('updates an unopened visible server without altering selected-channel authority', async () => {
  const h = harness();
  h.watch([serverId, otherServerId]);
  h.open.mockResolvedValue(detail(otherServerId, '8', 'Renamed'));
  h.latest().listener.invalidated(otherServerId, '8');
  await flush();
  expect(h.owner.getSnapshot()[otherServerId].data?.name).toBe('Renamed');
  expect(h.owner.getSnapshot()[serverId].data?.settingsVersion).toBe('7');
  expect(h.open).toHaveBeenCalledExactlyOnceWith(
    otherServerId,
    expect.any(AbortSignal),
  );
});
it('reuses equal authoritative observations and ignores duplicate/old notices', async () => {
  const h = harness();
  h.watch();
  h.latest().listener.ready(serverId, '7');
  h.latest().listener.invalidated(serverId, '6');
  await flush();
  expect(h.open).not.toHaveBeenCalled();
  h.open.mockResolvedValue(detail(serverId, '8'));
  h.latest().listener.invalidated(serverId, '8');
  await flush();
  h.latest().listener.invalidated(serverId, '8');
  await flush();
  expect(h.open).toHaveBeenCalledTimes(1);
});
it('merges image removals and never overwrites a newer acknowledgement', () => {
  const h = harness();
  h.owner.observe({ ...detail(), iconUrl: 'https://example.test/old' });
  h.owner.observe({
    serverId,
    name: 'Saved',
    settingsVersion: '9007199254740993',
  });
  h.owner.observe({
    ...detail(serverId, '8', 'Old'),
    iconUrl: 'https://example.test/old',
  });
  expect(h.owner.getSnapshot()[serverId].data).toMatchObject({
    name: 'Saved',
    settingsVersion: '9007199254740993',
    iconUrl: undefined,
  });
});
it('retains a scope until its last consumer releases it', () => {
  const h = harness();
  const releaseA = h.watch();
  const releaseB = h.owner.retain([serverId]);
  const connection = h.latest();
  releaseA();
  expect(connection.signal.aborted).toBe(false);
  releaseB();
  expect(connection.signal.aborted).toBe(true);
});
it('partitions more than 500 visible scopes without silently dropping any', () => {
  const h = harness();
  const ids = Array.from(
    { length: 1001 },
    (_, index) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  h.watch(ids);
  expect(h.connections.map((connection) => connection.ids.length)).toEqual([
    500, 500, 1,
  ]);
  expect(
    new Set(h.connections.flatMap((connection) => [...connection.ids])).size,
  ).toBe(1001);
});
it('caps reads at eight and serializes one coalesced follow-up per scope', async () => {
  const h = harness();
  const ids = Array.from(
    { length: 10 },
    (_, index) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  const pending = new Map(ids.map((id) => [id, deferred<ServerDetail>()]));
  h.open.mockImplementation((id: string) => pending.get(id)!.promise);
  h.watch(ids);
  const feed = h.latest();
  ids.forEach((id) => feed.listener.invalidated(id, '8'));
  expect(h.open).toHaveBeenCalledTimes(8);
  feed.listener.invalidated(ids[0], '9');
  feed.listener.invalidated(ids[0], '10');
  pending.get(ids[0])!.resolve(detail(ids[0], '10'));
  await flush();
  expect(h.open.mock.calls.filter(([id]) => id === ids[0])).toHaveLength(2);
  pending.forEach((gate, id) => gate.resolve(detail(id, '10')));
  await flush();
  expect(h.open.mock.calls.some(([id]) => id === ids[9])).toBe(true);
});
it('keeps an older in-flight snapshot dirty until its follow-up covers the target', async () => {
  const h = harness();
  h.watch();
  const first = deferred<ServerDetail>();
  const second = deferred<ServerDetail>();
  h.open.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  h.latest().listener.ready(serverId, '8');
  h.latest().listener.invalidated(serverId, '9');
  first.resolve(detail(serverId, '8'));
  await flush();
  expect(h.owner.getSnapshot()[serverId].stale).toBe(true);
  second.resolve(detail(serverId, '9'));
  await flush();
  expect(h.owner.getSnapshot()[serverId].stale).toBe(false);
});
it('withdraws only a denied scope and rejects late results', async () => {
  const h = harness();
  h.watch([serverId, otherServerId]);
  const pending = deferred<ServerDetail>();
  h.open.mockReturnValue(pending.promise);
  const feed = h.latest();
  feed.listener.invalidated(serverId, '8');
  feed.listener.unavailable(serverId);
  pending.resolve(detail(serverId, '8'));
  await flush();
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    unavailable: true,
    data: undefined,
  });
  expect(h.owner.getSnapshot()[otherServerId].data).toBeTruthy();
});
it('distinguishes transient read failure from confirmed HTTP denial', async () => {
  const h = harness();
  h.watch();
  h.open.mockRejectedValueOnce(new Error('network'));
  h.owner.retry(serverId);
  await flush();
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    stale: true,
    unavailable: false,
  });
  h.open.mockRejectedValueOnce(new ServerError('unavailable', false, true));
  h.owner.retry(serverId);
  await flush();
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    unavailable: true,
    data: undefined,
  });
});
it('suspends, renews tokens and retires prior-session reads without losing same-session observations', async () => {
  const h = harness();
  h.watch();
  const first = h.latest();
  h.owner.suspend();
  expect(first.signal.aborted).toBe(true);
  h.owner.resume();
  await flush();
  expect(h.latest().signal.aborted).toBe(false);
  setActiveSession({ ...session, accessToken: 'renewed' });
  expect(h.owner.getSnapshot()[serverId].data).toBeTruthy();
  const late = deferred<ServerDetail>();
  h.open.mockReturnValue(late.promise);
  h.owner.retry(serverId);
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: 'new-session' },
  });
  late.resolve(detail(serverId, '99', 'Old session'));
  await flush();
  expect(h.owner.getSnapshot()[serverId].data).toBeUndefined();
});
it('resumes metadata reads even when an aborted transport never settles', async () => {
  const h = harness();
  h.watch();
  const retired = deferred<ServerDetail>();
  h.open.mockReturnValueOnce(retired.promise);
  h.owner.retry(serverId);
  expect(h.open).toHaveBeenCalledTimes(1);
  h.owner.suspend();
  h.open.mockResolvedValue(detail(serverId, '8', 'Resumed'));
  h.owner.resume();
  await flush();
  expect(h.open).toHaveBeenCalledTimes(2);
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    data: { name: 'Resumed', settingsVersion: '8' },
    stale: false,
  });
  retired.resolve(detail(serverId, '99', 'Retired'));
  await flush();
  expect(h.owner.getSnapshot()[serverId].data?.name).toBe('Resumed');
});
it('allows an explicit retry after an unsettled metadata read times out', async () => {
  vi.useFakeTimers();
  const h = harness();
  h.watch();
  const retired = deferred<ServerDetail>();
  h.open.mockReturnValueOnce(retired.promise);
  h.owner.retry(serverId);
  await vi.advanceTimersByTimeAsync(15_000);
  h.open.mockResolvedValue(detail(serverId, '8', 'Retried'));
  h.owner.retry(serverId);
  await flush();
  expect(h.open).toHaveBeenCalledTimes(2);
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    data: { name: 'Retried', settingsVersion: '8' },
    stale: false,
  });
  retired.resolve(detail(serverId, '99', 'Retired'));
  await flush();
  expect(h.owner.getSnapshot()[serverId].data?.name).toBe('Retried');
});
it('reconnects sockets with bounded delays rather than polling HTTP', async () => {
  vi.useFakeTimers();
  const h = harness();
  h.watch();
  h.latest().listener.failed();
  expect(h.owner.getSnapshot()[serverId].stale).toBe(true);
  await vi.advanceTimersByTimeAsync(999);
  expect(h.connections).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.connections).toHaveLength(2);
  const reads = h.open.mock.calls.length;
  await vi.advanceTimersByTimeAsync(100_000);
  expect(h.open).toHaveBeenCalledTimes(reads);
});
it('does not enable live settings on an older backend without a revision', () => {
  const h = harness();
  h.owner.observe({
    id: serverId,
    name: 'Old',
    ownerMembershipId: session.identity.userId,
  });
  h.owner.retain([serverId]);
  expect(h.connections).toHaveLength(0);
});
it('keeps withdrawn metadata hidden during explicit read recovery', async () => {
  const h = harness();
  h.watch();
  h.owner.withdraw(serverId);
  const pending = deferred<ServerDetail>();
  h.open.mockReturnValue(pending.promise);
  h.owner.retry(serverId);
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    unavailable: true,
    data: undefined,
  });
  pending.resolve(detail(serverId, '8', 'Reauthorized'));
  await flush();
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    unavailable: false,
    data: { name: 'Reauthorized' },
  });
});

it('recovers a confirmed rejoin queued before the server scope is retained again', async () => {
  const h = harness();
  const release = h.watch();
  h.owner.withdraw(serverId);
  release();
  const pending = deferred<ServerDetail>();
  h.open.mockReturnValue(pending.promise);
  h.owner.retry(serverId);
  expect(h.open).not.toHaveBeenCalled();
  h.owner.retain([serverId]);
  expect(h.open).toHaveBeenCalledOnce();
  expect(h.owner.getSnapshot()[serverId].unavailable).toBe(true);
  pending.resolve(detail(serverId, '8', 'Rejoined'));
  await flush();
  expect(h.owner.getSnapshot()[serverId]).toMatchObject({
    unavailable: false,
    data: { name: 'Rejoined' },
  });
});
