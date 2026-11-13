import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mobileCallAudio } from './audio';
import { bindMobileCallLifecycle } from './PrivateCalls';
import type { PrivateCallSession } from '@discordia/shared';
const runtime = vi.hoisted(() => ({
  permission: vi.fn(async () => 'granted'),
  capture: vi.fn(),
  tracks: [] as {
    enabled: boolean;
    kind: string;
    stop: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }[],
  release: vi.fn(),
  peers: [] as { close: ReturnType<typeof vi.fn> }[],
  visible: true,
  state: 'active',
  change: undefined as (() => void) | undefined,
  background: undefined as (() => void) | undefined,
  locked: undefined as (() => void) | undefined,
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'test-id' }));
vi.mock('../../core/mobileChannelMessagesAdapter', () => ({ openNativeSocket: vi.fn() }));
vi.mock('../../core/mobileGatewaySession', () => ({
  mobileGatewaySession: { refresh: vi.fn() },
}));
vi.mock('../voice/nativeVoiceVisibility', () => ({
  loadNativeVoiceVisibility: async () => ({
    isVisible: () => runtime.visible,
    addListener: (_event: string, fn: () => void) => {
      if (_event === 'background') runtime.background = fn;
      if (_event === 'locked') runtime.locked = fn;
      return { remove: vi.fn() };
    },
  }),
}));
vi.mock('react-native', async () => ({
  ...(await import('../../../tests/nativePresentation')).nativePresentation,
  PermissionsAndroid: {
    PERMISSIONS: { RECORD_AUDIO: 'microphone' },
    RESULTS: { GRANTED: 'granted' },
    request: runtime.permission,
  },
  AppState: {
    get currentState() {
      return runtime.state;
    },
    addEventListener: (_event: string, fn: () => void) => {
      runtime.change = fn;
      return { remove: vi.fn() };
    },
  },
}));
vi.mock('react-native-webrtc', () => ({
  mediaDevices: { getUserMedia: runtime.capture },
  RTCPeerConnection: class {
    close = vi.fn();
    addTrack = vi.fn();
    constructor() {
      runtime.peers.push(this);
    }
  },
}));
function events() {
  return {
    signal: new AbortController().signal,
    ice: vi.fn(),
    connected: vi.fn(),
    failed: vi.fn(),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  runtime.tracks = [{ enabled: true, kind: 'audio', stop: vi.fn(), onended: null }];
  runtime.peers = [];
  runtime.permission.mockResolvedValue('granted');
  runtime.state = 'active';
  runtime.visible = true;
  runtime.capture.mockResolvedValue({
    getTracks: () => runtime.tracks,
    getAudioTracks: () => runtime.tracks,
    release: runtime.release,
  });
});
afterEach(() => {
  runtime.change = runtime.background = undefined;
});
it('requests audio permission only and releases native media on close', async () => {
  const device = await mobileCallAudio(events());
  expect(runtime.permission).toHaveBeenCalledExactlyOnceWith('microphone');
  expect(runtime.capture).toHaveBeenCalledWith({ audio: true, video: false });
  device.mute(true);
  expect(runtime.tracks[0].enabled).toBe(false);
  device.close();
  expect(runtime.tracks[0].stop).toHaveBeenCalled();
  expect(runtime.release).toHaveBeenCalledOnce();
  expect(runtime.peers[0].close).toHaveBeenCalledOnce();
});
it('denied permission never starts capture', async () => {
  runtime.permission.mockResolvedValue('denied');
  await expect(mobileCallAudio(events())).rejects.toThrow();
  expect(runtime.capture).not.toHaveBeenCalled();
});
it('cancellation during permission prevents late capture', async () => {
  let resolve!: (value: string) => void;
  runtime.permission.mockImplementationOnce(
    () =>
      new Promise(yes => {
        resolve = yes;
      }),
  );
  const controller = new AbortController();
  const pending = mobileCallAudio({ ...events(), signal: controller.signal });
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
  controller.abort();
  resolve('granted');
  await expect(pending).rejects.toThrow();
  expect(runtime.capture).not.toHaveBeenCalled();
});
it('capture finishing after teardown releases its native stream before creating a peer', async () => {
  let resolve!: (value: unknown) => void;
  runtime.capture.mockImplementationOnce(
    () =>
      new Promise(yes => {
        resolve = yes;
      }),
  );
  const controller = new AbortController();
  const pending = mobileCallAudio({ ...events(), signal: controller.signal });
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
  controller.abort();
  resolve({ getTracks: () => runtime.tracks, release: runtime.release });
  await expect(pending).rejects.toThrow();
  expect(runtime.release).toHaveBeenCalledOnce();
  expect(runtime.peers).toHaveLength(0);
});
it('preserves a visible permission dialog but closes on native background and resumes read-only', async () => {
  const owner = { resume: vi.fn(), suspend: vi.fn() };
  const dispose = bindMobileCallLifecycle(owner as unknown as PrivateCallSession);
  await Promise.resolve();
  await Promise.resolve();
  runtime.state = 'inactive';
  runtime.change!();
  expect(owner.suspend).not.toHaveBeenCalled();
  runtime.visible = false;
  runtime.background!();
  expect(owner.suspend).toHaveBeenCalledOnce();
  runtime.state = 'active';
  runtime.change!();
  expect(owner.resume).toHaveBeenCalled();
  dispose();
});

it('keeps a consented presentation in background, stops camera, and always ends on lock', async () => {
  const owner = { resume: vi.fn(), suspend: vi.fn() };
  const video = {
    keepsCallAlive: true,
    snapshot: { camera: { status: 'on', pending: false } },
    stopCamera: vi.fn(),
  };
  let recheck = () => {};
  const close = bindMobileCallLifecycle(
    owner as unknown as PrivateCallSession,
    () => video as unknown as import('../voice/MobileVoiceVideo').MobileVoiceVideo,
    apply => {
      recheck = apply;
    },
  );
  await Promise.resolve();
  await Promise.resolve();
  runtime.state = 'background';
  runtime.visible = false;
  runtime.background!();
  expect(video.stopCamera).toHaveBeenCalled();
  expect(owner.suspend).not.toHaveBeenCalled();
  video.keepsCallAlive = false;
  recheck();
  expect(owner.suspend).toHaveBeenCalledOnce();
  runtime.locked!();
  expect(owner.suspend).toHaveBeenCalledTimes(2);
  close();
});
