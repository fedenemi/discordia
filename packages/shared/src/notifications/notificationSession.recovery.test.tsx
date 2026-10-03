import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import { start, settle } from './notificationSession.test-support';
import {
  deferred,
  otherServerId,
  publisherEpoch,
  serverId,
  session,
  snapshot,
  subscriptionId,
} from './unreadLive.test-support';

beforeEach(() => {
  vi.useFakeTimers();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

describe('notification session recovery (T3 and R2 / AC1,4–7)', () => {
  it('repairs a control lost before the first heartbeat without fabricating receipt (R2/R5 / AC1,4,6)', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot())
      .mockReturnValueOnce(pending.promise);
    const h = await start([serverId], { readServer });
    await settle(() => h.live.ready());
    expect(readServer).toHaveBeenCalledTimes(1);
    // The baseline predates a committed mutation whose invalidation was lost.
    await settle(() => h.live.heartbeat('17', '1'));
    expect(
      h.live.attempts[0].connection.resync,
    ).toHaveBeenCalledExactlyOnceWith({
      subscription_id: subscriptionId,
      all: true,
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    expect(h.result.current.health).not.toBe('live');
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
      subscription_id: subscriptionId,
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '17',
      delivery_seq: '0',
    });
    await settle(() => pending.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    expect(h.result.current.health).toBe('live');
    await settle(() => h.live.heartbeat('18', '1'));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith(
      expect.objectContaining({ delivery_seq: '0', heartbeat_seq: '18' }),
    );
  });

  it('reconciles scope A when its lost control is followed by a scope B control (R2/R5 / AC1,4,6)', async () => {
    const pendingA = deferred<ServerUnreadSnapshot>();
    let changed = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) =>
      id === serverId && changed
        ? pendingA.promise
        : Promise.resolve(snapshot(id, changed)),
    );
    const h = await start([serverId, otherServerId], { readServer });
    await h.boot();
    changed = true;
    // Delivery 1 changed A but never reached the client; delivery 2 is received for B.
    await settle(() => h.live.invalidate('2', otherServerId));
    expect(
      h.live.attempts[0].connection.resync,
    ).toHaveBeenCalledExactlyOnceWith({
      subscription_id: subscriptionId,
      all: true,
    });
    expect(
      readServer.mock.calls.filter(([id]) => id === serverId),
    ).toHaveLength(2);
    expect(
      readServer.mock.calls.filter(([id]) => id === otherServerId).length,
    ).toBeLessThanOrEqual(3);
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    expect(h.result.current.snapshots[otherServerId]).toEqual(
      snapshot(otherServerId, true),
    );
    expect(h.result.current.health).not.toBe('live');
    expect(h.live.attempts[0].connection.ack).toHaveBeenCalledWith({
      subscription_id: subscriptionId,
      delivery_seq: '2',
    });
    await settle(() => pendingA.resolve(snapshot(serverId, true)));
    await settle(() => h.live.heartbeat('2', '2'));
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    expect(h.result.current.health).toBe('live');
    const reads = readServer.mock.calls.length;
    await settle(() => h.live.heartbeat('3', '2'));
    expect(readServer).toHaveBeenCalledTimes(reads);
  });

  it('processes unhealthy status at a repeated checkpoint without repeated sweeps (R2/R5 / AC4,6)', async () => {
    const h = await start();
    await settle(() => {
      h.live.ready();
      h.live.heartbeat('7');
    });
    expect(h.readServer).toHaveBeenCalledTimes(1);
    expect(h.result.current.health).toBe('live');
    await settle(() => h.live.heartbeat('7', '0', false));
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    for (let i = 0; i < 5; i += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => h.live.heartbeat('7', '0', false));
      expect(h.result.current.health).not.toBe('live');
      expect(h.readServer).toHaveBeenCalledTimes(2);
    }
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith(
      expect.objectContaining({ delivery_seq: '0', heartbeat_seq: '7' }),
    );
  });

  it('keeps provider-uncertain scopes hidden until reauthorization and a valid snapshot (R2/R8 / AC5,6)', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    let readsA = 0;
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) => {
      if (id === serverId && ++readsA === 2) return pending.promise;
      return Promise.resolve(snapshot(id, id === serverId));
    });
    const h = await start([serverId, otherServerId], { readServer });
    await h.boot();
    await settle(() =>
      h.live.emit({
        type: 'notification.recovery_required.v1',
        subscription_id: subscriptionId,
        server_ids: [serverId],
        reason: 'provider_unavailable',
        delivery_seq: '1',
      }),
    );
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(h.result.current.snapshots[otherServerId]).toEqual(
      snapshot(otherServerId),
    );
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.live.heartbeat('2', '1'));
    expect(h.result.current.health).not.toBe('live');
    expect(readServer).toHaveBeenCalledTimes(2);
    await settle(() => h.result.current.focus());
    expect(
      h.live.attempts.at(-1)!.connection.setScopes,
    ).toHaveBeenLastCalledWith(
      expect.arrayContaining([serverId, otherServerId]),
      expect.any(String),
    );
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(readsA).toBe(1);
    await settle(() => h.live.ready());
    expect(readsA).toBe(2);
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    await settle(() => pending.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    expect(
      readServer.mock.calls.filter(([id]) => id === otherServerId),
    ).toHaveLength(1);
    expect(h.result.current.health).toBe('live');
  });

  it('keeps confirmed denial hidden until a new navigation admission (R2/R8 / AC5,6)', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    let readsA = 0;
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) => {
      if (id === serverId && ++readsA === 2) return pending.promise;
      return Promise.resolve(snapshot(id, id === serverId));
    });
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() =>
      h.live.emit({
        type: 'notification.scope_revoked.v1',
        subscription_id: subscriptionId,
        server_id: serverId,
        delivery_seq: '1',
      }),
    );
    await settle(() => {
      h.live.heartbeat('2', '1');
      h.result.current.focus();
    });
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(readsA).toBe(1);
    // A different route is admitted before navigation returns to the denied server.
    await settle(() => h.result.current.retainScopes([otherServerId]));
    await settle(() => h.live.ready());
    await settle(() => h.result.current.retainScopes([serverId]));
    expect(
      h.live.attempts.at(-1)!.connection.setScopes,
    ).toHaveBeenLastCalledWith(
      expect.arrayContaining([serverId, otherServerId]),
      expect.any(String),
    );
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(readsA).toBe(1);
    await settle(() => h.live.ready());
    expect(readsA).toBe(2);
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    await settle(() => pending.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
  });

  it.each(['overflow', 'queue_reset'] as const)(
    'receipt-ACKs %s before recovery completes, even with a healthy source',
    async (reason) => {
      const pending = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot())
        .mockReturnValueOnce(pending.promise);
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() => h.live.recover('1', reason));
      expect(h.live.attempts[0].connection.ack).toHaveBeenCalledWith(
        expect.objectContaining({
          subscription_id: subscriptionId,
          delivery_seq: '1',
        }),
      );
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.result.current.health).not.toBe('live');
      await settle(() => h.live.heartbeat('2', '1'));
      expect(h.result.current.health).not.toBe('live');
      await settle(() => pending.resolve(snapshot(serverId, true)));
      expect(h.result.current.health).toBe('live');
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    },
  );

  it('repairs single-frame loss without ACKing the heartbeat advertised delivery counter', async () => {
    const h = await start();
    await h.boot();
    await settle(() => h.live.heartbeat('2', '1'));
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(
      h.live.attempts[0].connection.resync,
    ).toHaveBeenCalledExactlyOnceWith({
      subscription_id: subscriptionId,
      all: true,
    });
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
      subscription_id: subscriptionId,
      delivery_seq: '0',
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '2',
    });
    await settle(() => h.live.heartbeat('3', '1'));
    expect(h.readServer).toHaveBeenCalledTimes(2);
  });

  it('coalesces repeated targets and follows a higher delivery target arriving during recovery', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot())
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(snapshot(serverId, true));
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => {
      h.live.heartbeat('2', '1');
      h.live.heartbeat('3', '1');
      h.live.heartbeat('4', '2');
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    await settle(() => pending.resolve(snapshot()));
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    await settle(() => h.live.heartbeat('5', '2'));
    expect(readServer).toHaveBeenCalledTimes(3);
  });

  it('keeps a source incident degraded until its final post-catch-up snapshot barrier', async () => {
    const final = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(snapshot())
      .mockReturnValueOnce(final.promise);
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => {
      h.live.recover('1', 'source_gap');
      h.live.heartbeat('2', '1', false);
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.live.heartbeat('3', '1', false));
    expect(readServer).toHaveBeenCalledTimes(2);
    await settle(() => h.live.heartbeat('4', '1', true));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.live.recover('2', 'source_gap'));
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => final.resolve(snapshot(serverId, true)));
    await settle(() => h.live.heartbeat('5', '2'));
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    expect(h.result.current.health).toBe('live');
    await settle(() => h.live.recover('2', 'source_gap'));
    await settle(() => h.live.heartbeat('6', '2'));
    expect(readServer).toHaveBeenCalledTimes(3);
  });

  it.each(['checkpoint gap', 'publisher restart'])(
    'recovers from %s with one all-scope pass',
    async (cause) => {
      const h = await start([serverId, otherServerId]);
      await h.boot();
      await settle(() =>
        h.live.heartbeat(
          cause === 'checkpoint gap' ? '3' : '1',
          '0',
          true,
          cause === 'publisher restart'
            ? '40000000-0000-4000-8000-000000000003'
            : publisherEpoch,
        ),
      );
      expect(h.readServer).toHaveBeenCalledTimes(4);
      expect(h.live.attempts[0].connection.resync).toHaveBeenCalledWith({
        subscription_id: subscriptionId,
        all: true,
      });
    },
  );

  it('accepts any positive first checkpoint without assuming missing history', async () => {
    const h = await start();
    await settle(() => {
      h.live.ready();
      h.live.heartbeat('700', '0');
    });
    expect(h.readServer).toHaveBeenCalledTimes(1);
    expect(h.live.attempts[0].connection.resync).not.toHaveBeenCalled();
  });

  it('ACKs only received controls/checkpoints and ignores older checkpoint pairs', async () => {
    const h = await start();
    await settle(() => h.live.ready());
    await settle(() => h.live.recover('1'));
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
      subscription_id: subscriptionId,
      delivery_seq: '1',
    });
    await settle(() => h.live.heartbeat('100', '1'));
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
      subscription_id: subscriptionId,
      delivery_seq: '1',
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '100',
    });
    const count = h.readServer.mock.calls.length;
    await settle(() => h.live.heartbeat('99', '1', false));
    expect(h.readServer).toHaveBeenCalledTimes(count);
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith(
      expect.objectContaining({ heartbeat_seq: '100' }),
    );
  });

  it('keeps failed recovery stale without GET retry timers or healthy-heartbeat clearing', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockRejectedValueOnce(new UnreadError('service_unavailable'))
      .mockResolvedValue(snapshot());
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => h.live.recover('1', 'queue_reset'));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
    for (let i = 2; i <= 32; i += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => h.live.heartbeat(String(i), '1'));
    }
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.result.current.retry());
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.health).toBe('live');
  });

  it('makes no unread GETs during healthy idle, even across repeated heartbeats and focus', async () => {
    const h = await start();
    await h.boot();
    for (let i = 2; i <= 32; i += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => {
        h.live.heartbeat(String(i));
        h.result.current.focus();
      });
    }
    expect(h.readServer).toHaveBeenCalledTimes(1);
    expect(h.live.adapter.connect).toHaveBeenCalledTimes(1);
  });

  it('marks missing heartbeats degraded by four seconds and starts only a bounded recovery', async () => {
    const h = await start();
    await h.boot();
    await act(async () => vi.advanceTimersByTimeAsync(4001));
    expect(h.result.current.health).not.toBe('live');
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    await act(async () => vi.advanceTimersByTimeAsync(120000));
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.live.heartbeat('2', '0'));
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).toBe('live');
  });

  it('hides revoked/provider-uncertain scopes and ignores their old pending snapshots', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockReturnValueOnce(pending.promise);
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => h.live.recover('1', 'provider_unavailable'));
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    await settle(() =>
      h.live.emit({
        type: 'notification.scope_revoked.v1',
        subscription_id: subscriptionId,
        server_id: serverId,
        delivery_seq: '2',
      }),
    );
    await settle(() => pending.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(h.live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
      [],
      expect.any(String),
    );
  });
});
