import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaStreamTrack, RTCPeerConnection } from 'react-native-webrtc';
import { MobileVoiceVideo } from './MobileVoiceVideo';

const native = vi.hoisted(() => ({ permission: vi.fn(), capture: vi.fn() }));
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  PermissionsAndroid: {
    request: native.permission,
    PERMISSIONS: { CAMERA: 'camera' },
    RESULTS: { GRANTED: 'granted' },
  },
}));

class Track extends EventTarget {
  kind = 'video';
  readyState = 'live';
  enabled = true;
  muted = false;
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}
class Stream {
  static instances: Stream[] = [];
  readonly url = `native-stream-${Stream.instances.length}`;
  release = vi.fn();
  getTracks = () => this.tracks;
  getVideoTracks = () => this.tracks.filter(track => track.kind === 'video');
  toURL = () => this.url;
  constructor(readonly tracks: Track[]) {
    Stream.instances.push(this);
  }
}
class Channel {
  label = 'discordia.video-state.v1';
  ordered = true;
  maxRetransmits = -1;
  maxPacketLifeTime = -1;
  bufferedAmount = 0;
  readyState = 'open';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  // Native close is asynchronous: readyState may still say open on return.
  close = vi.fn();
  receive(camera: boolean, screen = false) {
    this.onmessage?.({ data: JSON.stringify({ camera, screen }) });
  }
}
function lane(mid: string, kind: string) {
  const sender = {
    track: null as Track | null,
    replaceTrack: vi.fn(async (track: Track | null) => {
      sender.track = track;
    }),
  };
  return {
    mid,
    direction: 'recvonly',
    currentDirection: 'sendrecv',
    receiver: { track: Object.assign(new Track(), { kind }) },
    sender,
  };
}
class Peer {
  lanes = [lane('audio', 'audio'), lane('camera', 'video'), lane('screen', 'video')];
  channel = new Channel();
  ondatachannel?: (event: { channel: Channel }) => void;
  createDataChannel = vi.fn(() => this.channel);
  addTransceiver = vi.fn(() => this.lanes[this.addTransceiver.mock.calls.length]);
  getTransceivers = () => this.lanes;
}

const rtc = {
  MediaStream: Stream,
  mediaDevices: { getUserMedia: native.capture },
} as unknown as typeof import('react-native-webrtc');
let media: MobileVoiceVideo;
let changed: ReturnType<typeof vi.fn<() => void>>;
let capture: Stream;
let camera: Track;

async function settle() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}
async function peer(id = 'peer', offerer = true) {
  const connection = new Peer();
  media.addPeer(id, connection as unknown as RTCPeerConnection, offerer);
  if (!offerer) connection.ondatachannel?.({ channel: connection.channel });
  await media.negotiated(id, !offerer);
  return connection;
}
function receive(connection: Peer, index = 1, id = 'peer') {
  const transceiver = connection.lanes[index];
  media.receiveTrack(
    id,
    transceiver.receiver.track as unknown as MediaStreamTrack,
    transceiver as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Stream.instances = [];
  camera = new Track();
  capture = new Stream([camera]);
  native.permission.mockResolvedValue('granted');
  native.capture.mockResolvedValue(capture);
  changed = vi.fn();
  media = new MobileVoiceVideo(changed);
  media.prepare(rtc);
});
afterEach(() => media.close());

describe('native camera lifecycle and audio isolation', () => {
  it('captures only after an explicit action, replaces only camera, and stops before detach', async () => {
    const connection = await peer();
    expect(native.permission).not.toHaveBeenCalled();
    expect(native.capture).not.toHaveBeenCalled();
    media.setCamera(true, rtc);
    await settle();
    expect(native.permission).toHaveBeenCalledWith('camera');
    expect(native.capture).toHaveBeenCalledWith({
      audio: false,
      video: { facingMode: 'user', width: 640, height: 480, frameRate: 24 },
    });
    expect(media.snapshot.localCameraUrl).toBe(capture.url);
    expect(connection.lanes[1].sender.track).toBe(camera);
    expect(connection.channel.send).toHaveBeenLastCalledWith(
      '{"camera":true,"screen":false}',
    );
    media.setCamera(false, rtc);
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(capture.release).toHaveBeenCalledOnce();
    expect(media.snapshot.localCameraUrl).toBeUndefined();
    expect(connection.channel.send).toHaveBeenLastCalledWith(
      '{"camera":false,"screen":false}',
    );
    await settle();
    expect(connection.lanes[1].sender.track).toBeNull();
    expect(connection.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
    expect(connection.lanes[2].sender.replaceTrack).not.toHaveBeenCalled();
  });

  it.each(['denied', 'never_ask_again'])(
    'handles %s camera permission without touching peers',
    async permission => {
      const connection = await peer();
      native.permission.mockResolvedValue(permission);
      media.setCamera(true, rtc);
      await settle();
      expect(native.capture).not.toHaveBeenCalled();
      expect(media.snapshot.error).toContain('Ajustes');
      expect(connection.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
    },
  );

  it('cancels a pending dialog without capturing or automatically retrying', async () => {
    let grant!: (value: string) => void;
    native.permission.mockReturnValue(
      new Promise(resolve => {
        grant = resolve;
      }),
    );
    media.setCamera(true, rtc);
    media.setCamera(true, rtc);
    media.setCamera(false, rtc);
    grant('granted');
    await settle();
    expect(native.permission).toHaveBeenCalledOnce();
    expect(native.capture).not.toHaveBeenCalled();
    expect(media.snapshot.camera.status).toBe('off');
    expect(media.snapshot.error).toBeUndefined();
  });

  it('releases capture completing after teardown without reviving preview or peer state', async () => {
    let finish!: (value: Stream) => void;
    native.capture.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    media.setCamera(true, rtc);
    await settle();
    media.close();
    const notifications = changed.mock.calls.length;
    finish(capture);
    await settle();
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(capture.release).toHaveBeenCalledOnce();
    expect(media.snapshot.localCameraUrl).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(notifications);
  });

  it('stops on native track ending and allows an explicit fresh capture', async () => {
    await peer();
    media.setCamera(true, rtc);
    await settle();
    camera.readyState = 'ended';
    camera.dispatchEvent(new Event('ended'));
    expect(media.snapshot.camera.status).toBe('off');
    expect(capture.release).toHaveBeenCalledOnce();
    camera = new Track();
    native.capture.mockResolvedValue(new Stream([camera]));
    media.setCamera(true, rtc);
    await settle();
    expect(media.snapshot.camera.status).toBe('on');
  });

  it('cleans every track from an invalid native capture', async () => {
    const audio = Object.assign(new Track(), { kind: 'audio' });
    const invalid = new Stream([camera, audio]);
    native.capture.mockResolvedValue(invalid);
    media.setCamera(true, rtc);
    await settle();
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(invalid.release).toHaveBeenCalledOnce();
    expect(media.snapshot.camera.status).not.toBe('on');
  });
});

describe('negotiation, publication and display-state failure', () => {
  it('waits for the native answer to finish before attaching an active camera', async () => {
    media.setCamera(true, rtc);
    await settle();
    const connection = new Peer();
    media.addPeer('peer', connection as unknown as RTCPeerConnection, false);
    connection.ondatachannel?.({ channel: connection.channel });
    await media.negotiated('peer', true);
    expect(connection.lanes[1].sender.replaceTrack).not.toHaveBeenCalled();
    expect(media.snapshot.camera.status).toBe('on');
    await media.negotiated('peer', false);
    expect(connection.lanes[1].sender.track).toBe(camera);
  });

  it('attaches an already-active camera to a new peer only after its state channel opens', async () => {
    media.setCamera(true, rtc);
    await settle();
    const connection = new Peer();
    connection.channel.readyState = 'connecting';
    media.addPeer('peer', connection as unknown as RTCPeerConnection, true);
    await media.negotiated('peer', false);
    expect(connection.lanes[1].sender.replaceTrack).not.toHaveBeenCalled();
    connection.channel.readyState = 'open';
    connection.channel.onopen?.();
    await settle();
    expect(connection.lanes[1].sender.track).toBe(camera);
    expect(connection.channel.send).toHaveBeenLastCalledWith(
      '{"camera":true,"screen":false}',
    );
  });

  it('detects native replacement resolving without updating its sender, then cleans other peers', async () => {
    const good = await peer();
    const broken = await peer('broken');
    broken.lanes[1].sender.replaceTrack.mockImplementation(async () => {});
    media.setCamera(true, rtc);
    await settle();
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(good.lanes[1].sender.track).toBeNull();
    expect(media.snapshot.error).toContain('audio sigue');
    expect(good.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
  });

  it.each(['malformed', 'closed', 'congested', 'send-failed'])(
    'stops local video on %s state channel without waiting for native close',
    async mode => {
      const connection = await peer();
      receive(connection);
      connection.channel.receive(true);
      media.setCamera(true, rtc);
      await settle();
      if (mode === 'malformed')
        connection.channel.onmessage?.({ data: '{"camera":"on"}' });
      if (mode === 'closed') connection.channel.onclose?.();
      if (mode === 'congested') {
        connection.channel.bufferedAmount = 1025;
        connection.channel.onopen?.();
      }
      if (mode === 'send-failed') {
        connection.channel.send.mockImplementation(() => {
          throw new Error('closed');
        });
        connection.channel.onopen?.();
      }
      expect(camera.stop).toHaveBeenCalledOnce();
      expect(media.snapshot.remoteCameraUrls.size).toBe(0);
      expect(media.snapshot.error).toContain('video no está disponible');
      await settle();
      expect(connection.lanes[1].sender.track).toBeNull();
      expect(connection.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
      media.setCamera(true, rtc);
      expect(native.capture).toHaveBeenCalledOnce();
    },
  );

  it('keeps newer publication after a delayed detach and ignores callbacks of removed peers', async () => {
    const connection = await peer();
    media.setCamera(true, rtc);
    await settle();
    let finish!: () => void;
    connection.lanes[1].sender.replaceTrack.mockImplementationOnce(async track => {
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      connection.lanes[1].sender.track = track;
    });
    media.setCamera(false, rtc);
    await settle();
    const next = new Track();
    native.capture.mockResolvedValue(new Stream([next]));
    media.setCamera(true, rtc);
    await settle();
    finish();
    await settle();
    expect(connection.lanes[1].sender.track).toBe(next);
    const callback = connection.channel.onmessage!;
    media.removePeer('peer');
    await peer();
    callback({ data: '{"camera":true,"screen":false}' });
    expect(media.snapshot.remoteCameraUrls.size).toBe(0);
  });
});

it('adopts early native tracks by camera MID, hides off/muted/ended video, and frees only view containers', async () => {
  const connection = new Peer();
  media.addPeer('peer', connection as unknown as RTCPeerConnection, false);
  connection.ondatachannel?.({ channel: connection.channel });
  connection.channel.receive(true, true);
  receive(connection, 2);
  receive(connection, 1);
  expect(media.snapshot.remoteCameraUrls.size).toBe(0);
  await media.negotiated('peer', true);
  expect(connection.lanes[1].direction).toBe('sendrecv');
  const view = Stream.instances.at(-1)!;
  expect(view.tracks).toEqual([connection.lanes[1].receiver.track]);
  expect(media.snapshot.remoteCameraUrls.get('peer')).toBe(view.url);
  connection.channel.receive(false, true);
  expect(media.snapshot.remoteCameraUrls.size).toBe(0);
  connection.channel.receive(true);
  const track = connection.lanes[1].receiver.track;
  track.muted = true;
  track.dispatchEvent(new Event('mute'));
  expect(media.snapshot.remoteCameraUrls.size).toBe(0);
  track.muted = false;
  track.dispatchEvent(new Event('unmute'));
  expect(media.snapshot.remoteCameraUrls.get('peer')).toBe(view.url);
  track.readyState = 'ended';
  track.dispatchEvent(new Event('ended'));
  expect(media.snapshot.remoteCameraUrls.size).toBe(0);
  media.removePeer('peer');
  expect(view.release).toHaveBeenCalledWith(false);
  expect(track.stop).not.toHaveBeenCalled();
  const notifications = changed.mock.calls.length;
  track.dispatchEvent(new Event('unmute'));
  expect(changed).toHaveBeenCalledTimes(notifications);
});
