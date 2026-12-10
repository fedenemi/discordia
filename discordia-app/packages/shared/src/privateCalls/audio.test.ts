import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivateCallAudio } from './audio';
import { deferred, deviceFixture } from './fixtures.test-support';
import type { CallAudioDevice } from './audio';
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const owners: PrivateCallAudio[] = [];
function setup(factory = deviceFixture().factory) {
  const send = vi.fn(),
    changed = vi.fn(),
    failed = vi.fn();
  const audio = new PrivateCallAudio(factory, send, changed, failed);
  owners.push(audio);
  return { audio, send, changed, failed };
}
afterEach(() => {
  owners.splice(0).forEach((audio) => audio.close());
  vi.useRealTimers();
});
describe('shared private audio negotiation', () => {
  it('queues early ICE until remote SDP, answers once and ignores duplicate offers', async () => {
    const d = deviceFixture(),
      f = setup(d.factory);
    f.audio.start(false);
    f.audio.receive({
      type: 'ice',
      candidate: 'early',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });
    await flush();
    expect(d.peer.addIceCandidate).not.toHaveBeenCalled();
    f.audio.receive({ type: 'offer', sdp: 'offer' });
    f.audio.receive({ type: 'offer', sdp: 'offer' });
    await flush();
    expect(d.peer.addIceCandidate).toHaveBeenCalledWith({
      candidate: 'early',
      sdpMid: '0',
      sdpMLineIndex: 0,
    });
    expect(
      d.peer.setRemoteDescription.mock.invocationCallOrder[0],
    ).toBeLessThan(d.peer.addIceCandidate.mock.invocationCallOrder[0]);
    expect(d.peer.createAnswer).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledWith({ type: 'answer', sdp: 'answer' });
  });
  it('the caller never answers an offer from the wrong negotiation role', async () => {
    const d = deviceFixture(),
      f = setup(d.factory);
    f.audio.start(true);
    await flush();
    f.audio.receive({ type: 'offer', sdp: 'glare' });
    f.audio.receive({ type: 'answer', sdp: 'valid' });
    await flush();
    expect(d.peer.createAnswer).not.toHaveBeenCalled();
    expect(d.peer.setRemoteDescription).toHaveBeenCalledExactlyOnceWith({
      type: 'answer',
      sdp: 'valid',
    });
  });
  it('closing during capture aborts and releases the late device without negotiation', async () => {
    const d = deviceFixture(),
      pending = deferred<CallAudioDevice>();
    const factory = vi.fn(async () => pending.promise);
    const f = setup(factory);
    f.audio.start(true);
    f.audio.close();
    pending.resolve(d.device);
    await flush();
    expect(d.device.close).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('permission failure and a bounded connection timeout close resources', async () => {
    vi.useFakeTimers();
    const denied = setup(
      vi.fn(async () => {
        throw new Error('permission');
      }),
    );
    denied.audio.start(true);
    await flush();
    expect(denied.failed).toHaveBeenCalledOnce();
    const d = deviceFixture(),
      timeout = setup(d.factory);
    timeout.audio.start(true);
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.device.close).toHaveBeenCalledOnce();
    expect(timeout.failed).toHaveBeenCalledOnce();
  });
  it('a connected peer clears the timeout and native failure still retires it', async () => {
    vi.useFakeTimers();
    const d = deviceFixture(),
      f = setup(d.factory);
    f.audio.start(true);
    await flush();
    d.events().connected();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(f.failed).not.toHaveBeenCalled();
    expect(f.changed).toHaveBeenLastCalledWith('connected');
    d.events().failed();
    expect(d.device.close).toHaveBeenCalledOnce();
    expect(f.failed).toHaveBeenCalledOnce();
  });
});

it.each([true, false])(
  'prepares media before SDP for caller=%s without opening camera',
  async (offerer) => {
    const d = deviceFixture();
    const prepare = vi.fn();
    d.device.prepare = prepare;
    const f = setup(d.factory);
    f.audio.start(offerer);
    await flush();
    expect(d.device.prepare).toHaveBeenCalledExactlyOnceWith(offerer);
    if (!offerer) {
      f.audio.receive({ type: 'offer', sdp: 'offer' });
      await flush();
    }
    const create = offerer ? d.peer.createOffer : d.peer.createAnswer;
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      create.mock.invocationCallOrder[0],
    );
  },
);
