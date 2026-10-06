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
  finiteResyncResponder,
  healthyCheckpointWindow,
  otherServerId,
  publisherEpoch,
  restartReadRace,
  restartSnapshotGates,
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
  it.each(['server recovery', 'missed delivery'])(
    'terminates the closed resync response loop for %s (DIS-274 T1 / AC1,2)',
    async (cause) => {
      const pending = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot())
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(snapshot(serverId, true));
      const h = await start([serverId], { readServer });
      await h.boot();
      const connection = h.live.attempts[0].connection;
      const responses = finiteResyncResponder(connection, h.live.emit, '1');
      await settle(() => {
        if (cause === 'server recovery') h.live.recover('1', 'source_gap');
        else h.live.heartbeat('2', '1');
      });
      await settle();
      // Assert before releasing the GET: ACK is receipt, not snapshot completion.
      const expectedRequests = cause === 'server recovery' ? 0 : 1;
      expect(connection.resync).toHaveBeenCalledTimes(expectedRequests);
      expect(responses).toHaveLength(expectedRequests);
      const delivery = cause === 'server recovery' ? '1' : '2';
      expect(connection.ack).toHaveBeenCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: delivery,
      });
      if (cause === 'missed delivery') {
        expect(connection.resync).toHaveBeenCalledWith({
          subscription_id: subscriptionId,
          all: true,
        });
        expect(connection.ack).toHaveBeenCalledWith(
          expect.objectContaining({ heartbeat_seq: '2', delivery_seq: '0' }),
        );
        expect(responses[0]).toEqual({
          type: 'notification.recovery_required.v1',
          subscription_id: subscriptionId,
          all: true,
          reason: 'source_gap',
          delivery_seq: '2',
        });
      }
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.result.current.health).not.toBe('live');
      await settle(() => pending.resolve(snapshot(serverId, true)));
      const healthyCheckpoint = cause === 'server recovery' ? 2 : 3;
      await settle(() => h.live.heartbeat(String(healthyCheckpoint), delivery));
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(3);
      const settledReads = readServer.mock.calls.length;
      for (
        let checkpoint = healthyCheckpoint + 1;
        checkpoint <= healthyCheckpoint + 16;
        checkpoint += 1
      ) {
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        await settle(() => h.live.heartbeat(String(checkpoint), delivery));
      }
      expect(readServer).toHaveBeenCalledTimes(settledReads);
      expect(connection.resync).toHaveBeenCalledTimes(expectedRequests);
      expect(connection.ack).toHaveBeenLastCalledWith(
        expect.objectContaining({
          heartbeat_seq: String(healthyCheckpoint + 16),
          delivery_seq: delivery,
        }),
      );
      // A later delivered invalidation still updates without a navigation action.
      readServer.mockResolvedValue(snapshot());
      await settle(() => h.live.invalidate(String(BigInt(delivery) + 1n)));
      expect(readServer).toHaveBeenCalledTimes(settledReads + 1);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    },
  );

  it.each(['overflow', 'queue_reset'] as const)(
    'ACKs %s receipt before its snapshot barrier without echo or duplicate work (DIS-274 T2 / AC1,2)',
    async (reason) => {
      const pending = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot(serverId, true))
        .mockReturnValueOnce(pending.promise);
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() => h.live.recover('1', reason));
      const connection = h.live.attempts[0].connection;
      expect(connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '1',
      });
      expect(connection.resync).not.toHaveBeenCalled();
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      await settle(() => {
        h.live.recover('1', reason);
        h.live.heartbeat('2', '1');
      });
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.result.current.health).not.toBe('live');
      await settle(() => pending.resolve(snapshot()));
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.result.current.health).toBe('live');
    },
  );

  it.each(['overflow', 'queue_reset'] as const)(
    'requests one recovery for a genuinely missing state control revealed by %s (DIS-274 T2 / AC1,2)',
    async (reason) => {
      const h = await start();
      await h.boot();
      const connection = h.live.attempts[0].connection;
      const responses = finiteResyncResponder(connection, h.live.emit, '2');
      // Delivery 1 was lost. Delivery 2 is a recovery control, not an invalidation.
      await settle(() => h.live.recover('2', reason));
      await settle();
      expect(connection.resync).toHaveBeenCalledExactlyOnceWith({
        subscription_id: subscriptionId,
        all: true,
      });
      expect(responses).toHaveLength(1);
      expect(connection.ack).toHaveBeenCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '2',
      });
      expect(connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '3',
      });
      await settle(() => h.live.heartbeat('2', '3'));
      expect(h.result.current.health).toBe('live');
      expect(h.readServer.mock.calls.length).toBeLessThanOrEqual(3);
    },
  );

  it.each(['source_gap', 'overflow', 'queue_reset'] as const)(
    'bounds scoped %s controls and ignores duplicate/lower targets (DIS-274 T2 / AC2)',
    async (reason) => {
      const h = await start([serverId, otherServerId]);
      await h.boot();
      const control = (seq: string, ids: string[]) => ({
        type: 'notification.recovery_required.v1' as const,
        subscription_id: subscriptionId,
        server_ids: ids,
        reason,
        delivery_seq: seq,
      });
      await settle(() => h.live.emit(control('1', [serverId])));
      expect(
        h.readServer.mock.calls.filter(([id]) => id === otherServerId),
      ).toHaveLength(1);
      expect(
        h.readServer.mock.calls.filter(([id]) => id === serverId),
      ).toHaveLength(2);
      await settle(() => h.live.heartbeat('2', '1'));
      expect(h.result.current.health).toBe('live');
      await settle(() => h.live.emit(control('2', [otherServerId])));
      await settle(() => h.live.heartbeat('3', '2'));
      expect(h.readServer).toHaveBeenCalledTimes(4);
      await settle(() => {
        h.live.emit(control('2', [otherServerId]));
        h.live.emit(control('1', [serverId]));
        // A lower all-scope target must not reopen completed incident work.
        h.live.emit({
          type: 'notification.recovery_required.v1',
          subscription_id: subscriptionId,
          all: true,
          reason,
          delivery_seq: '1',
        });
      });
      expect(h.readServer).toHaveBeenCalledTimes(4);
      expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '2',
      });
      await settle(() => h.live.recover('3', reason));
      await settle(() => h.live.heartbeat('4', '3'));
      expect(h.readServer).toHaveBeenCalledTimes(6);
      expect(h.result.current.health).toBe('live');
      expect(h.live.attempts[0].connection.resync).not.toHaveBeenCalled();
    },
  );

  it('keeps higher scoped recovery targets dirty until a serialized covering snapshot (DIS-274 T2 / AC2)', async () => {
    const initial = deferred<ServerUnreadSnapshot>();
    const covering = deferred<ServerUnreadSnapshot>();
    let readsA = 0;
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) => {
      if (id !== serverId) return Promise.resolve(snapshot(id));
      readsA += 1;
      if (readsA === 2) return initial.promise;
      if (readsA === 3) return covering.promise;
      return Promise.resolve(snapshot(id));
    });
    const h = await start([serverId, otherServerId], { readServer });
    await h.boot();
    const recover = (seq: string) =>
      h.live.emit({
        type: 'notification.recovery_required.v1',
        subscription_id: subscriptionId,
        server_ids: [serverId],
        reason: 'source_gap',
        delivery_seq: seq,
      });
    await settle(() => recover('1'));
    await settle(() => {
      recover('2');
      recover('2');
      recover('1');
      h.live.heartbeat('2', '2');
    });
    expect(readsA).toBe(2);
    await settle(() => initial.resolve(snapshot()));
    expect(readsA).toBe(3);
    expect(h.result.current.health).not.toBe('live');
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    await settle(() => h.live.heartbeat('3', '2'));
    expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
    await settle(() => covering.resolve(snapshot(serverId, true)));
    expect(h.result.current.health).toBe('live');
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    expect(
      readServer.mock.calls.filter(([id]) => id === otherServerId),
    ).toHaveLength(1);
    expect(h.live.attempts[0].connection.resync).not.toHaveBeenCalled();
  });

  it.each(['control first', 'checkpoint first'])(
    'requires a final source barrier with %s and overlapping passes (DIS-274 T2 / AC2)',
    async (order) => {
      const initial = deferred<ServerUnreadSnapshot>();
      const final = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot())
        .mockReturnValueOnce(initial.promise)
        .mockReturnValueOnce(final.promise)
        .mockResolvedValue(snapshot(serverId, true));
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() => {
        if (order === 'control first') h.live.recover('1', 'source_gap');
        h.live.heartbeat('2', order === 'control first' ? '1' : '0', false);
        if (order === 'checkpoint first') h.live.recover('1', 'source_gap');
      });
      for (let seq = 3; seq <= 5; seq += 1) {
        await settle(() => h.live.heartbeat(String(seq), '1', false));
      }
      expect(readServer).toHaveBeenCalledTimes(2);
      await settle(() => h.live.heartbeat('6', '1', true));
      expect(h.result.current.health).not.toBe('live');
      // Duplicate/lower controls cannot pretend to be the final barrier.
      await settle(() => h.live.recover('1', 'source_gap'));
      expect(readServer).toHaveBeenCalledTimes(2);
      await settle(() => h.live.recover('2', 'source_gap'));
      await settle(() => initial.resolve(snapshot()));
      expect(readServer).toHaveBeenCalledTimes(3);
      await settle(() => h.live.heartbeat('7', '2', true));
      expect(h.result.current.health).not.toBe('live');
      // A new unhealthy interval starts while the prior final read is pending.
      await settle(() => {
        h.live.heartbeat('8', '2', false);
        h.live.recover('3', 'source_gap');
      });
      await settle(() => final.resolve(snapshot()));
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(4);
      expect(h.result.current.health).not.toBe('live');
      await settle(() => h.live.heartbeat('9', '3', true));
      expect(h.result.current.health).not.toBe('live');
      await settle(() => h.live.recover('4', 'source_gap'));
      await settle(() => h.live.heartbeat('10', '4', true));
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(5);
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      expect(h.result.current.health).toBe('live');
      expect(h.live.attempts[0].connection.resync).not.toHaveBeenCalled();
    },
  );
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

  it.each([
    ['response first', true],
    ['HTTP first', true],
    ['response first', false],
    ['HTTP first', false],
  ] as const)(
    'recovers delayed restart snapshots: %s, later HTTP usable=%s (DIS-274 R13 / AC2,3,4)',
    async (order, usable) => {
      const race = restartReadRace();
      const h = await start(race.ids, { readServer: race.readServer });
      await h.boot();
      await settle(() => {
        h.live.recover('1', 'publisher_stale');
        h.live.heartbeat('2', '1', false);
      });
      await settle(() => race.finish('outage'));
      const connection = h.live.attempts[0].connection;
      const responseGate = deferred<void>();
      const responses = finiteResyncResponder(
        connection,
        (control) => {
          void responseGate.promise.then(() => h.live.emit(control));
        },
        '1',
      );
      const epoch = '40000000-0000-4000-8000-000000000003';
      await settle(() => h.live.heartbeat('1', '1', true, epoch));
      race.ids.forEach((id) => expect(race.readsFor(id)).toBe(3));
      expect(connection.resync).toHaveBeenCalledExactlyOnceWith({
        subscription_id: subscriptionId,
        all: true,
      });
      if (order === 'response first')
        await settle(() => responseGate.resolve());
      await settle(() => race.finish('cover'));
      if (order === 'HTTP first') await settle(() => responseGate.resolve());
      expect(responses).toHaveLength(1);
      expect(connection.ack).toHaveBeenCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '2',
      });
      expect(h.result.current.health).not.toBe('live');
      expect(h.result.current.error).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => h.live.heartbeat('2', '2', true, epoch));
      // One already-authorized later coverage read, then a final snapshot only
      // after initial coverage succeeds. A response never authorizes another resync.
      race.ids.forEach((id) => expect(race.readsFor(id)).toBe(4));
      await settle(() => race.finish('late', usable));
      let lastCheckpoint = 2;
      if (usable) {
        await settle(() => h.live.heartbeat('3', '2', true, epoch));
        expect(h.result.current.health).not.toBe('live');
        race.ids.forEach((id) => expect(race.readsFor(id)).toBe(5));
        await settle(() => race.finish('final', true));
        await settle(() => h.live.heartbeat('4', '2', true, epoch));
        lastCheckpoint = 4;
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.error).toBe('');
      }
      const settledReads = race.readServer.mock.calls.length;
      // Exact bound: baseline + outage + early cover + later cover; successful
      // coverage also requires one final snapshot. No synthetic final control.
      expect(settledReads).toBe(race.ids.length * (usable ? 5 : 4));
      await healthyCheckpointWindow(lastCheckpoint, (seq) =>
        settle(() => h.live.heartbeat(seq, '2', true, epoch)),
      );
      expect(race.readServer).toHaveBeenCalledTimes(settledReads);
      expect(connection.resync).toHaveBeenCalledTimes(1);
      expect(responses).toHaveLength(1);
      race.ids.forEach((id) => {
        expect(h.result.current.snapshots[id]).toEqual(snapshot(id, usable));
        if (usable) expect(h.result.current.scopeHealth[id]).toBe('live');
        else expect(h.result.current.scopeHealth[id]).not.toBe('live');
      });
      expect(connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        publisher_epoch: epoch,
        heartbeat_seq: String(lastCheckpoint + 16),
        delivery_seq: '2',
      });
      if (!usable) {
        expect(h.result.current.health).not.toBe('live');
        expect(h.result.current.error).toBeTruthy();
      }
    },
  );

  it.each(['successful coverage', 'exhausted coverage'] as const)(
    'automatically covers failed restart reads on healthy source return: %s (DIS-274 R11 / AC2,3,4)',
    async (outcome) => {
      const ids = [serverId, otherServerId];
      const gates = restartSnapshotGates(ids);
      let phase: 'baseline' | 'outage' | 'cover' | 'final' = 'baseline';
      const readServer = vi.fn<UnreadAdapter['readServer']>((id) =>
        phase === 'baseline'
          ? Promise.resolve(snapshot(id))
          : gates.get(id)![phase].promise,
      );
      const readsFor = (id: string) =>
        readServer.mock.calls.filter(([readId]) => readId === id).length;
      const h = await start(ids, { readServer });
      await h.boot();
      ids.forEach((id) => expect(readsFor(id)).toBe(1));
      const connection = h.live.attempts[0].connection;
      const resync = vi.mocked(connection.resync);
      phase = 'outage';
      await settle(() => h.live.recover('1', 'publisher_stale'));
      // Receipt ACK precedes both blocked snapshot responses. A contiguous
      // publisher_stale instruction itself must never request a resync.
      expect(connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        delivery_seq: '1',
      });
      expect(connection.resync).not.toHaveBeenCalled();
      ids.forEach((id) => expect(readsFor(id)).toBe(2));
      await settle(() => h.live.heartbeat('2', '1', false));
      await settle(() => {
        // Gateway's actual 502 mapping is unexpected_response, not 503's
        // service_unavailable. Both initial outage reads fail without coverage.
        gates.forEach((gate) =>
          gate.outage.reject(new UnreadError('unexpected_response')),
        );
      });
      expect(h.result.current.error).toBeTruthy();
      expect(h.result.current.health).not.toBe('live');
      for (let checkpoint = 3; checkpoint <= 5; checkpoint += 1) {
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        await settle(() => h.live.heartbeat(String(checkpoint), '1', false));
      }
      ids.forEach((id) => expect(readsFor(id)).toBe(2));
      expect(connection.resync).not.toHaveBeenCalled();

      const restartedEpoch = '40000000-0000-4000-8000-000000000003';
      const responses = finiteResyncResponder(connection, h.live.emit, '1');
      phase = 'cover';
      await settle(() => h.live.heartbeat('1', '1', true, restartedEpoch));
      await settle();
      // This observation is meaningful source recovery. It must admit one
      // bounded covering attempt, even though the earlier target failed.
      ids.forEach((id) => expect(readsFor(id)).toBe(3));
      expect(resync.mock.calls.length).toBeLessThanOrEqual(1);
      expect(responses).toHaveLength(resync.mock.calls.length);
      expect(connection.ack).toHaveBeenCalledWith(
        expect.objectContaining({
          publisher_epoch: restartedEpoch,
          heartbeat_seq: '1',
          delivery_seq: '1',
        }),
      );
      ids.forEach((id) =>
        expect(h.result.current.snapshots[id]).toEqual(snapshot(id)),
      );
      expect(h.result.current.health).not.toBe('live');
      let receivedDelivery = responses.length ? '2' : '1';
      let lastCheckpoint = 1;

      if (outcome === 'exhausted coverage') {
        await settle(() =>
          gates.forEach((gate) =>
            gate.cover.reject(new UnreadError('unexpected_response')),
          ),
        );
        // One covering attempt, plus at most one serialized higher-target
        // follow-up if the epoch resync response dirtied an already started GET.
        ids.forEach((id) =>
          expect(readsFor(id)).toBeLessThanOrEqual(3 + responses.length),
        );
        ids.forEach((id) =>
          expect(h.result.current.snapshots[id]).toEqual(snapshot(id)),
        );
        expect(h.result.current.error).toBeTruthy();
        expect(h.result.current.health).not.toBe('live');
      } else {
        phase = 'final';
        await settle(() =>
          gates.forEach((gate, id) => gate.cover.resolve(snapshot(id, true))),
        );
        // A real interval still needs a final all-scope control. A legitimate
        // resync response can supply that observed barrier; otherwise deliver
        // the source's final control after its successful initial covering pass.
        if (!responses.length)
          await settle(() => h.live.recover('2', 'source_gap'));
        receivedDelivery = '2';
        await settle(() => h.live.heartbeat('2', '2', true, restartedEpoch));
        expect(h.result.current.health).not.toBe('live');
        ids.forEach((id) =>
          expect(h.result.current.scopeHealth[id]).not.toBe('live'),
        );
        ids.forEach((id) => {
          expect(readsFor(id)).toBeGreaterThanOrEqual(4);
          expect(readsFor(id)).toBeLessThanOrEqual(4 + responses.length);
        });
        await settle(() =>
          gates.forEach((gate, id) => gate.final.resolve(snapshot(id, true))),
        );
        await settle(() => h.live.heartbeat('3', '2', true, restartedEpoch));
        lastCheckpoint = 3;
        ids.forEach((id) => {
          expect(readsFor(id)).toBeLessThanOrEqual(4 + responses.length);
          expect(h.result.current.snapshots[id]).toEqual(snapshot(id, true));
          expect(h.result.current.scopeHealth[id]).toBe('live');
        });
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.error).toBe('');
      }
      const settledReads = readServer.mock.calls.length;
      const settledResyncs = resync.mock.calls.length;
      // 32 seconds of fresh checkpoints on the unchanged source/target must
      // neither poll after success nor retry an exhausted failed attempt.
      await healthyCheckpointWindow(lastCheckpoint, (seq) =>
        settle(() =>
          h.live.heartbeat(seq, receivedDelivery, true, restartedEpoch),
        ),
      );
      expect(readServer).toHaveBeenCalledTimes(settledReads);
      expect(connection.resync).toHaveBeenCalledTimes(settledResyncs);
      expect(h.live.attempts).toHaveLength(1);
      expect(connection.ack).toHaveBeenLastCalledWith({
        subscription_id: subscriptionId,
        publisher_epoch: restartedEpoch,
        heartbeat_seq: String(lastCheckpoint + 16),
        delivery_seq: receivedDelivery,
      });
      if (outcome === 'successful coverage') {
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.error).toBe('');
      } else {
        expect(h.result.current.health).not.toBe('live');
        expect(h.result.current.error).toBeTruthy();
      }
    },
  );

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
