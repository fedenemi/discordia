import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { start, settle } from './notificationSession.test-support';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import {
  deferred,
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

describe('token handover barrier and counter isolation (R16 / AC1,4,6; T3/T4)', () => {
  it.each([true, false])(
    'retains pre-promotion barrier evidence with initial marker received: %s (R16/R14)',
    async (initialMarkerReceived) => {
      const baseline = deferred<ServerUnreadSnapshot>();
      const coveringSnapshot = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot(serverId, true))
        .mockReturnValueOnce(baseline.promise)
        .mockReturnValueOnce(coveringSnapshot.promise)
        .mockResolvedValue(snapshot());
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() =>
        setActiveSession({ ...session, accessToken: 'dis-271-renewed-token' }),
      );
      const candidate = h.live.attempts[1];
      await settle(() => h.live.ready(1));
      expect(readServer).toHaveBeenCalledTimes(2);
      await settle(() => {
        h.live.heartbeat('1', initialMarkerReceived ? '0' : '1', false);
        if (initialMarkerReceived) h.live.recover('1', 'source_gap');
        // When marker 1 is lost, the caught-up checkpoint identifies the end
        // of the observed unhealthy interval before its final control arrives.
        h.live.heartbeat('2', '1', !initialMarkerReceived);
      });
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        publisher_epoch: publisherEpoch,
        heartbeat_seq: '2',
        delivery_seq: initialMarkerReceived ? '1' : '0',
      });
      await settle(() => {
        h.live.recover('2', 'source_gap');
        h.live.heartbeat('3', '2', true);
      });
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        publisher_epoch: publisherEpoch,
        heartbeat_seq: '3',
        delivery_seq: '2',
      });

      // Recovery dirties the pending baseline; one serialized follow-up covers target 2.
      await settle(() => baseline.resolve(snapshot()));
      expect(readServer).toHaveBeenCalledTimes(3);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      await settle(() => h.live.heartbeat('4', '2', true));
      expect(readServer).toHaveBeenCalledTimes(3);
      await settle(() => coveringSnapshot.resolve(snapshot()));
      expect(h.live.attempts[0].connection.close).toHaveBeenCalledTimes(1);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      expect(readServer).toHaveBeenCalledTimes(3);

      // No second final control is needed after promotion for this completed incident.
      for (let checkpoint = 5; checkpoint <= 7; checkpoint += 1) {
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        await settle(() => h.live.heartbeat(String(checkpoint), '2', true));
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.scopeHealth[serverId]).toBe('live');
        expect(readServer).toHaveBeenCalledTimes(3);
      }
    },
  );

  it('retires failed old recovery counters before detecting a lost new sequence 1 (R16/R15)', async () => {
    const replacement = deferred<ServerUnreadSnapshot>();
    const missedSignalRead = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot())
      .mockRejectedValueOnce(new UnreadError('service_unavailable'))
      .mockReturnValueOnce(replacement.promise)
      .mockReturnValueOnce(missedSignalRead.promise)
      .mockResolvedValue(snapshot(serverId, true));
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => h.live.recover('10'));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.health).not.toBe('live');
    expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
    expect(h.live.attempts[0].connection.ack).toHaveBeenLastCalledWith({
      subscription_id: subscriptionId,
      delivery_seq: '10',
    });

    await settle(() =>
      setActiveSession({ ...session, accessToken: 'dis-271-renewed-token' }),
    );
    const candidate = h.live.attempts[1];
    await settle(() => {
      h.live.ready(1);
      h.live.heartbeat('1', '0', true);
    });
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    expect(candidate.connection.ack).toHaveBeenLastCalledWith({
      subscription_id: '30000000-0000-4000-8000-000000000002',
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '1',
      delivery_seq: '0',
    });
    await settle(() => replacement.resolve(snapshot()));
    expect(h.result.current.health).toBe('live');
    expect(h.result.current.scopeHealth[serverId]).toBe('live');
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    expect(h.live.attempts[0].signal.aborted).toBe(true);
    expect(readServer).toHaveBeenCalledTimes(3);
    // Captured callbacks from the retired subscription cannot advance new coverage.
    await settle(() => {
      h.live.invalidate('11', serverId, 0);
      h.live.emit(
        {
          type: 'notification.heartbeat.v1',
          subscription_id: subscriptionId,
          publisher_epoch: publisherEpoch,
          heartbeat_seq: '2',
          delivery_seq: '10',
          healthy: true,
        },
        0,
      );
    });
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());

    // A committed change has no delivered invalidation on the new subscription.
    await settle(() => h.live.heartbeat('2', '1', true));
    expect(candidate.connection.resync).toHaveBeenCalledExactlyOnceWith({
      subscription_id: '30000000-0000-4000-8000-000000000002',
      all: true,
    });
    expect(readServer).toHaveBeenCalledTimes(4);
    expect(h.result.current.health).not.toBe('live');
    expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    expect(candidate.connection.ack).toHaveBeenLastCalledWith({
      subscription_id: '30000000-0000-4000-8000-000000000002',
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '2',
      delivery_seq: '0',
    });
    await settle(() => h.live.heartbeat('3', '1', true));
    expect(readServer).toHaveBeenCalledTimes(4);
    expect(candidate.connection.resync).toHaveBeenCalledTimes(1);
    await settle(() => missedSignalRead.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
    expect(h.result.current.health).toBe('live');
    expect(h.result.current.scopeHealth[serverId]).toBe('live');
    await settle(() => h.live.heartbeat('4', '1', true));
    expect(readServer).toHaveBeenCalledTimes(4);
    expect(candidate.connection.ack).toHaveBeenLastCalledWith({
      subscription_id: '30000000-0000-4000-8000-000000000002',
      publisher_epoch: publisherEpoch,
      heartbeat_seq: '4',
      delivery_seq: '0',
    });
    expect(h.result.current.health).toBe('live');
  });
});

describe('unhealthy source during token handover (R13 / AC4,6; T3/T4)', () => {
  it.each([
    { completionOrder: 'snapshot first', initialControl: true },
    { completionOrder: 'checkpoint first', initialControl: true },
    { completionOrder: 'snapshot first', initialControl: false },
    { completionOrder: 'checkpoint first', initialControl: false },
  ])(
    'preserves the incident through promotion with $completionOrder (initial control received: $initialControl)',
    async ({ completionOrder, initialControl }) => {
      const replacement = deferred<ServerUnreadSnapshot>();
      const final = deferred<ServerUnreadSnapshot>();
      const initialDelivery = initialControl ? '1' : '0';
      const finalDelivery = initialControl ? '2' : '1';
      let finalBarrier = false;
      let activeReads = 0;
      let maximumActiveReads = 0;
      let startedReads = 0;
      const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) => {
        const read = ++startedReads;
        activeReads += 1;
        maximumActiveReads = Math.max(maximumActiveReads, activeReads);
        try {
          if (read === 1) return snapshot(id, true);
          if (read === 2) return await replacement.promise;
          if (finalBarrier) return await final.promise;
          return snapshot(id);
        } finally {
          activeReads -= 1;
        }
      });
      const h = await start([serverId], { readServer });
      await h.boot();
      expect(h.result.current.health).toBe('live');
      await settle(() =>
        setActiveSession({ ...session, accessToken: 'dis-271-renewed-token' }),
      );
      expect(h.live.attempts).toHaveLength(2);
      const candidate = h.live.attempts[1];
      await settle(() => h.live.ready(1));
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();

      // Source failure is observed while the replacement baseline is still pending.
      await settle(() => {
        h.live.heartbeat('1', '0', false);
        if (initialControl) h.live.recover('1', 'source_gap');
      });
      for (let i = 0; i < 3; i += 1) {
        await settle(() => h.live.heartbeat('1', initialDelivery, false));
        expect(readServer).toHaveBeenCalledTimes(2);
      }
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        delivery_seq: initialDelivery,
        publisher_epoch: publisherEpoch,
        heartbeat_seq: '1',
      });
      await settle(() => replacement.resolve(snapshot()));
      expect(h.result.current.health).not.toBe('live');
      expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      // One baseline and at most one serialized initial incident follow-up.
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(3);
      const initialReads = readServer.mock.calls.length;
      for (let checkpoint = 2; checkpoint <= 4; checkpoint += 1) {
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        await settle(() =>
          h.live.heartbeat(String(checkpoint), initialDelivery, false),
        );
        expect(readServer).toHaveBeenCalledTimes(initialReads);
        expect(h.result.current.health).not.toBe('live');
        expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
      }

      // A healthy checkpoint cannot replace the final source recovery control.
      await settle(() => h.live.heartbeat('5', initialDelivery, true));
      expect(readServer).toHaveBeenCalledTimes(initialReads);
      expect(h.result.current.health).not.toBe('live');
      expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
      finalBarrier = true;
      await settle(() => h.live.recover(finalDelivery, 'source_gap'));
      expect(readServer).toHaveBeenCalledTimes(initialReads + 1);
      expect(h.result.current.health).not.toBe('live');
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        delivery_seq: finalDelivery,
      });

      if (completionOrder === 'snapshot first') {
        await settle(() => final.resolve(snapshot(serverId, true)));
        expect(h.result.current.health).not.toBe('live');
        expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
        await settle(() => h.live.heartbeat('6', finalDelivery, true));
      } else {
        await settle(() => h.live.heartbeat('6', finalDelivery, true));
        expect(h.result.current.health).not.toBe('live');
        expect(h.result.current.scopeHealth[serverId]).not.toBe('live');
        await settle(() => final.resolve(snapshot(serverId, true)));
      }
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      expect(h.live.attempts[0].connection.close).toHaveBeenCalledTimes(1);
      expect(candidate.connection.close).not.toHaveBeenCalled();
      expect(maximumActiveReads).toBe(1);
      const completedReads = readServer.mock.calls.length;
      await settle(() => {
        h.live.recover(finalDelivery, 'source_gap');
        h.live.heartbeat('7', finalDelivery, true);
      });
      expect(readServer).toHaveBeenCalledTimes(completedReads);
      expect(h.result.current.health).toBe('live');
    },
  );
});
