import { afterEach, expect, it, vi } from 'vitest';
import { createMobileCallAudio } from './audio';
const v = vi.hoisted(() => ({
  addPeer: vi.fn(),
  negotiated: vi.fn(async () => {}),
  prepare: vi.fn(),
  close: vi.fn(),
  receiveTrack: vi.fn(),
  microphone: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'test' }, PermissionsAndroid: {} }));
vi.mock('../voice/nativeVoiceVisibility', () => ({
  loadNativeVoiceVisibility: async () => null,
}));
vi.mock('../voice/MobileVoiceVideo', () => ({
  MobileVoiceVideo: class {
    addPeer = v.addPeer;
    negotiated = v.negotiated;
    prepare = v.prepare;
    close = v.close;
    receiveTrack = v.receiveTrack;
  },
}));
const mock = vi.hoisted(() => ({
  stop: vi.fn(),
  release: vi.fn(),
  peer: {
    addTrack: vi.fn(),
    close: vi.fn(),
    ontrack: undefined as undefined | ((event: unknown) => void),
    setRemoteDescription: vi.fn(async () => {}),
    setLocalDescription: vi.fn(async () => {}),
    createOffer: vi.fn(),
    createAnswer: vi.fn(),
  },
}));
vi.mock('react-native-webrtc', () => ({
  mediaDevices: {
    getUserMedia: async () => ({
      getTracks: () => [{ kind: 'audio', stop: mock.stop }],
      getAudioTracks: () => [],
      release: mock.release,
    }),
  },
  RTCPeerConnection: class {
    constructor() {
      return mock.peer;
    }
  },
  RTCSessionDescription: class {
    constructor(value: object) {
      Object.assign(this, value);
    }
  },
}));
afterEach(() => vi.clearAllMocks());
it.each([true, false])(
  'native private media adopts SDP for offerer=%s and owns video teardown',
  async offerer => {
    const changed = vi.fn();
    const device = await createMobileCallAudio(changed)({
      signal: new AbortController().signal,
      ice: vi.fn(),
      connected: vi.fn(),
      failed: vi.fn(),
    });
    device.prepare!(offerer);
    expect(v.addPeer).toHaveBeenCalledWith('remote', mock.peer, offerer);
    await device.peer.setRemoteDescription({
      type: offerer ? 'answer' : 'offer',
      sdp: 'sdp',
    });
    expect(v.negotiated).toHaveBeenLastCalledWith('remote', !offerer);
    if (!offerer) {
      await device.peer.setLocalDescription({ type: 'answer', sdp: 'answer' });
      expect(v.negotiated).toHaveBeenLastCalledWith('remote', false);
    }
    const track = { kind: 'video' };
    const transceiver = {};
    mock.peer.ontrack!({ track, transceiver });
    expect(v.receiveTrack).toHaveBeenCalledWith('remote', track, transceiver);
    device.close();
    expect(v.close).toHaveBeenCalledOnce();
    expect(mock.stop).toHaveBeenCalledOnce();
    expect(mock.release).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenLastCalledWith(null);
  },
);
