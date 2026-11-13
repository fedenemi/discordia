import { afterEach, expect, it, vi } from 'vitest';
import { webCallAudio } from './audio';
const v = vi.hoisted(() => ({
  addPeer: vi.fn(),
  negotiated: vi.fn(),
  close: vi.fn(),
  reserve: vi.fn(),
  answer: vi.fn(),
  slots: vi.fn(() => undefined),
}));
vi.mock('../voice/VoiceVideo', () => ({
  VoiceVideo: class {
    addPeer = v.addPeer;
    negotiated = v.negotiated;
    close = v.close;
  },
}));
vi.mock('@discordia/shared', async (original) => ({
  ...(await original<object>()),
  reserveVoiceVideoSlots: v.reserve,
  prepareVoiceVideoAnswer: v.answer,
  negotiatedVoiceVideoSlots: v.slots,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
it.each([true, false])(
  'negotiates independent video lanes for offerer=%s and closes video with audio',
  async (offerer) => {
    const track = { kind: 'audio', stop: vi.fn(), enabled: true };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    const peer = {
      addTrack: vi.fn(),
      close: vi.fn(),
      setRemoteDescription: vi.fn(async () => {}),
      setLocalDescription: vi.fn(async () => {}),
      createOffer: vi.fn(),
      createAnswer: vi.fn(),
    };
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        constructor() {
          return peer;
        }
      },
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    const changed = vi.fn();
    const remote = vi.fn();
    const d = await webCallAudio(
      remote,
      changed,
    )({
      signal: new AbortController().signal,
      ice: vi.fn(),
      connected: vi.fn(),
      failed: vi.fn(),
    });
    d.prepare!(offerer);
    expect(v.addPeer).toHaveBeenCalledWith('remote', peer, offerer);
    if (offerer) {
      expect(v.reserve).toHaveBeenCalledWith(peer);
      await d.peer.setLocalDescription({ type: 'offer', sdp: 'offer' });
      await d.peer.setRemoteDescription({ type: 'answer', sdp: 'answer' });
    } else {
      await d.peer.setRemoteDescription({ type: 'offer', sdp: 'offer' });
      expect(v.answer).toHaveBeenCalledWith(peer);
      await d.peer.setLocalDescription({ type: 'answer', sdp: 'answer' });
    }
    expect(v.negotiated).toHaveBeenCalled();
    d.mute(true);
    expect(track.enabled).toBe(false);
    expect(v.close).not.toHaveBeenCalled();
    d.close();
    expect(v.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenLastCalledWith(null);
  },
);
