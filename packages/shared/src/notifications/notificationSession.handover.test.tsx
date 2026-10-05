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
  finiteResyncResponder,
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
  it.each([
    { cause: 'server recovery', order: 'snapshot first' },
    { cause: 'server recovery', order: 'checkpoint first' },
    { cause: 'missed delivery', order: 'snapshot first' },
    { cause: 'missed delivery', order: 'checkpoint first' },
  ])(
    'terminates candidate $cause with $order and fences the retired feed (DIS-274 T3 / AC1,2,5)',
    async ({ cause, order }) => {
      const baseline = deferred<ServerUnreadSnapshot>();
      const covering = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot(serverId, true))
        .mockReturnValueOnce(baseline.promise)
        .mockReturnValueOnce(covering.promise)
        .mockResolvedValue(snapshot());
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() =>
        setActiveSession({ ...session, accessToken: 'dis-274-renewed-token' }),
      );
      const candidate = h.live.attempts[1];
      const responses = finiteResyncResponder(
        candidate.connection,
        (control) => h.live.emit(control, 1),
        '1',
      );
      await settle(() => {
        h.live.ready(1);
        h.live.heartbeat('1', '0');
      });
      await settle(() => {
        if (cause === 'server recovery') h.live.recover('1', 'source_gap');
        else h.live.heartbeat('2', '1');
      });
      await settle();
      const expectedRequests = cause === 'server recovery' ? 0 : 1;
      const delivery = cause === 'server recovery' ? '1' : '2';
      const healthyCheckpoint = cause === 'server recovery' ? 2 : 3;
      expect(candidate.connection.resync).toHaveBeenCalledTimes(
        expectedRequests,
      );
      expect(responses).toHaveLength(expectedRequests);
      expect(candidate.connection.ack).toHaveBeenCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        delivery_seq: delivery,
      });
      if (cause === 'missed delivery') {
        expect(candidate.connection.ack).toHaveBeenCalledWith(
          expect.objectContaining({ heartbeat_seq: '2', delivery_seq: '0' }),
        );
      }
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      await settle(() => baseline.resolve(snapshot()));
      expect(readServer).toHaveBeenCalledTimes(3);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      if (order === 'snapshot first') {
        await settle(() => covering.resolve(snapshot()));
        // Candidate work stays isolated until its covering checkpoint arrives.
        expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
        expect(h.result.current.snapshots[serverId]).toEqual(
          snapshot(serverId, true),
        );
        expect(h.result.current.health).toBe('live');
        await settle(() =>
          h.live.heartbeat(String(healthyCheckpoint), delivery),
        );
      } else {
        await settle(() =>
          h.live.heartbeat(String(healthyCheckpoint), delivery),
        );
        expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
        expect(h.result.current.snapshots[serverId]).toEqual(
          snapshot(serverId, true),
        );
        expect(h.result.current.health).toBe('live');
        await settle(() => covering.resolve(snapshot()));
      }
      expect(h.live.attempts[0].connection.close).toHaveBeenCalledTimes(1);
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      const promotedDelivery = String(BigInt(delivery) + 1n);
      await settle(() => h.live.recover(promotedDelivery, 'source_gap'));
      await settle(() =>
        h.live.heartbeat(String(healthyCheckpoint + 1), promotedDelivery),
      );
      expect(readServer).toHaveBeenCalledTimes(4);
      expect(candidate.connection.resync).toHaveBeenCalledTimes(
        expectedRequests,
      );
      expect(h.result.current.health).toBe('live');
      await settle(() => {
        h.live.invalidate('1', serverId, 0);
        h.live.emit(
          {
            type: 'notification.recovery_required.v1',
            subscription_id: subscriptionId,
            all: true,
            reason: 'source_gap',
            delivery_seq: '2',
          },
          0,
        );
      });
      expect(readServer).toHaveBeenCalledTimes(4);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(candidate.connection.ack).toHaveBeenLastCalledWith(
        expect.objectContaining({
          delivery_seq: promotedDelivery,
          heartbeat_seq: String(healthyCheckpoint + 1),
        }),
      );
      // The same socket is now active. A newly lost control still requests one
      // recovery; the contiguous response must terminate after promotion too.
      const missed = String(BigInt(promotedDelivery) + 1n);
      const responseDelivery = String(BigInt(missed) + 1n);
      const promotedResponses = finiteResyncResponder(
        candidate.connection,
        (control) => h.live.emit(control, 1),
        missed,
      );
      await settle(() =>
        h.live.heartbeat(String(healthyCheckpoint + 2), missed),
      );
      await settle();
      expect(candidate.connection.resync).toHaveBeenCalledTimes(
        expectedRequests + 1,
      );
      expect(promotedResponses).toHaveLength(1);
      await settle(() =>
        h.live.heartbeat(String(healthyCheckpoint + 3), responseDelivery),
      );
      expect(candidate.connection.ack).toHaveBeenLastCalledWith(
        expect.objectContaining({
          delivery_seq: responseDelivery,
          heartbeat_seq: String(healthyCheckpoint + 3),
        }),
      );
      expect(h.result.current.health).toBe('live');
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(6);
    },
  );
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
    {
      completionOrder: 'snapshot first',
      initialControl: true,
      initialOrder: 'checkpoint first',
    },
    {
      completionOrder: 'checkpoint first',
      initialControl: true,
      initialOrder: 'checkpoint first',
    },
    {
      completionOrder: 'snapshot first',
      initialControl: false,
      initialOrder: 'checkpoint first',
    },
    {
      completionOrder: 'checkpoint first',
      initialControl: false,
      initialOrder: 'checkpoint first',
    },
    {
      completionOrder: 'snapshot first',
      initialControl: true,
      initialOrder: 'control first',
    },
    {
      completionOrder: 'checkpoint first',
      initialControl: true,
      initialOrder: 'control first',
    },
  ])(
    'preserves the incident through promotion with $completionOrder (initial control received: $initialControl; initial order: $initialOrder)',
    async ({ completionOrder, initialControl, initialOrder }) => {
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
      let incumbentCheckpoint = 1;
      const refreshIncumbent = () =>
        h.live.emit(
          {
            type: 'notification.heartbeat.v1',
            subscription_id: subscriptionId,
            publisher_epoch: publisherEpoch,
            heartbeat_seq: String(++incumbentCheckpoint),
            delivery_seq: '0',
            healthy: true,
          },
          0,
        );
      const responses = initialControl
        ? finiteResyncResponder(
            candidate.connection,
            (control) => h.live.emit(control, 1),
            '1',
          )
        : undefined;
      await settle(() => h.live.ready(1));
      expect(readServer).toHaveBeenCalledTimes(2);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();

      // Source failure is observed while the replacement baseline is still pending.
      await settle(() => {
        if (initialOrder === 'control first') {
          h.live.recover('1', 'source_gap');
          h.live.heartbeat('1', '1', false);
        } else {
          h.live.heartbeat('1', '0', false);
          if (initialControl) h.live.recover('1', 'source_gap');
        }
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
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      // One baseline and at most one serialized initial incident follow-up.
      expect(readServer.mock.calls.length).toBeLessThanOrEqual(3);
      const initialReads = readServer.mock.calls.length;
      for (let checkpoint = 2; checkpoint <= 4; checkpoint += 1) {
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        await settle(() => {
          refreshIncumbent();
          h.live.heartbeat(String(checkpoint), initialDelivery, false);
        });
        expect(readServer).toHaveBeenCalledTimes(initialReads);
        expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.scopeHealth[serverId]).toBe('live');
        expect(h.result.current.snapshots[serverId]).toEqual(
          snapshot(serverId, true),
        );
      }

      // Existing checkpoint-first cases prove a healthy checkpoint cannot replace
      // the final control. New control-first cases receive the final control
      // before any healthy checkpoint can compensate for lost initial evidence.
      await settle(() =>
        h.live.heartbeat(
          '5',
          initialDelivery,
          initialOrder !== 'control first',
        ),
      );
      expect(readServer).toHaveBeenCalledTimes(initialReads);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      finalBarrier = true;
      await settle(() => h.live.recover(finalDelivery, 'source_gap'));
      expect(readServer).toHaveBeenCalledTimes(initialReads + 1);
      expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
      expect(h.result.current.snapshots[serverId]).toEqual(
        snapshot(serverId, true),
      );
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        delivery_seq: finalDelivery,
      });

      if (completionOrder === 'snapshot first') {
        await settle(() => final.resolve(snapshot()));
        expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
        expect(h.result.current.snapshots[serverId]).toEqual(
          snapshot(serverId, true),
        );
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.scopeHealth[serverId]).toBe('live');
        await settle(() => h.live.heartbeat('6', finalDelivery, true));
      } else {
        await settle(() => h.live.heartbeat('6', finalDelivery, true));
        expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
        expect(h.result.current.snapshots[serverId]).toEqual(
          snapshot(serverId, true),
        );
        expect(h.result.current.health).toBe('live');
        expect(h.result.current.scopeHealth[serverId]).toBe('live');
        await settle(() => final.resolve(snapshot()));
      }
      expect(candidate.connection.close).not.toHaveBeenCalled();
      expect(maximumActiveReads).toBe(1);
      if (initialControl) {
        expect(candidate.connection.resync).not.toHaveBeenCalled();
        expect(responses).toHaveLength(0);
      }
      expect(h.live.attempts[0].connection.close).toHaveBeenCalledTimes(1);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.result.current.health).toBe('live');
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      const completedReads = readServer.mock.calls.length;
      await settle(() => {
        h.live.recover(finalDelivery, 'source_gap');
        h.live.heartbeat('7', finalDelivery, true);
      });
      expect(readServer).toHaveBeenCalledTimes(completedReads);
      expect(h.result.current.health).toBe('live');
      const oldAckCount = vi.mocked(h.live.attempts[0].connection.ack).mock
        .calls.length;
      await settle(() => {
        h.live.invalidate('1', serverId, 0);
        h.live.emit(
          {
            type: 'notification.recovery_required.v1',
            subscription_id: subscriptionId,
            all: true,
            reason: 'source_gap',
            delivery_seq: '2',
          },
          0,
        );
      });
      expect(readServer).toHaveBeenCalledTimes(completedReads);
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.live.attempts[0].connection.ack).toHaveBeenCalledTimes(
        oldAckCount,
      );
      expect(h.live.attempts[0].connection.close).toHaveBeenCalledTimes(1);
      expect(candidate.connection.ack).toHaveBeenLastCalledWith({
        subscription_id: '30000000-0000-4000-8000-000000000002',
        publisher_epoch: publisherEpoch,
        heartbeat_seq: '7',
        delivery_seq: finalDelivery,
      });
    },
  );
});
