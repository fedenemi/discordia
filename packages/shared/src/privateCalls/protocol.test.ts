import { describe, it, expect } from 'vitest';
import { parseCallEvent, parsePrivateCall, callReasons } from './protocol';
import { call, id, me } from './fixtures.test-support';
describe('private-call runtime contract', () => {
  it('accepts all terminal reasons and current participant state', () => {
    expect(parsePrivateCall(call(), me)).toEqual(call());
    for (const reason of callReasons)
      expect(
        parsePrivateCall(
          call({
            state: 'ended',
            revision: 2,
            reason,
            ended_at: '2026-11-08T12:01:00Z',
          }),
          me,
        ).reason,
      ).toBe(reason);
  });
  it.each([
    { revision: -1 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { caller_id: id(2) },
    { state: 'active' },
    { state: 'ended' },
    { callee_endpoint: 'private-session' },
    { created_at: 'yesterday' },
    { ring_deadline: '2026-11-08T12:00:00Z' },
    { reason: 'no_answer' },
    { state: 'recording' },
  ])('rejects invalid state %j', (patch) => {
    expect(() => parsePrivateCall({ ...call(), ...patch }, me)).toThrow();
  });
  it('rejects foreign users and malformed negotiation without consuming other protocols', () => {
    expect(() => parsePrivateCall(call(), id(90))).toThrow();
    expect(parseCallEvent({ type: 'dm.ready.v1' }, me)).toBeUndefined();
    const signal = {
      type: 'call.signal.v1',
      call_id: id(20),
      source_endpoint: id(11),
      target_endpoint: id(10),
      revision: 1,
      signal: { type: 'offer', sdp: 'offer' },
    };
    expect(parseCallEvent(signal, me)).toEqual(signal);
    expect(() =>
      parseCallEvent(
        { ...signal, signal: { type: 'offer', sdp: 'x'.repeat(16385) } },
        me,
      ),
    ).toThrow();
    expect(() =>
      parseCallEvent({ ...signal, source_endpoint: id(10) }, me),
    ).toThrow();
    expect(() =>
      parseCallEvent({ type: 'call.error.v1', code: 'raw_database_error' }, me),
    ).toThrow();
  });
});
