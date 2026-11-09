import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaStreamTrack, RTCPeerConnection } from 'react-native-webrtc';
import { MobileVoiceVideo } from './MobileVoiceVideo';

const native = vi.hoisted(() => ({
  permission: vi.fn(),
  capture: vi.fn(),
  display: vi.fn(),
}));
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
  mediaDevices: { getUserMedia: native.capture, getDisplayMedia: native.display },
} as unknown as typeof import('react-native-webrtc');
let media: MobileVoiceVideo;
let changed: ReturnType<typeof vi.fn<() => void>>;
let capture: Stream;
let camera: Track;
const screenNative = {
  isVisible: vi.fn(() => true),
  addListener: vi.fn(() => ({ remove: vi.fn() })),
  startScreenAudio: vi.fn<(lease: string, microphone: boolean) => Promise<void>>(
    async () => {},
  ),
  stopScreenAudio: vi.fn(),
};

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
  media.prepare(rtc, screenNative);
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
  const view = Stream.instances.find(
    stream => stream.tracks[0] === connection.lanes[1].receiver.track,
  )!;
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

function screenStream() {
  const stream = new Stream([new Track()]);
  native.display.mockResolvedValue(stream);
  return stream;
}

it('shares both sources, delivers them to newcomers, and stops only screen on system end', async () => {
  const connection = await peer();
  const screen = screenStream();
  media.setCamera(true, rtc);
  media.setScreen(true, true);
  await settle();
  expect(screenNative.startScreenAudio).toHaveBeenCalledWith(expect.any(String), true);
  expect(native.display).toHaveBeenCalledWith({
    android: { createConfigForDefaultDisplay: true },
  });
  expect(connection.lanes[1].sender.track).toBe(camera);
  expect(connection.lanes[2].sender.track).toBe(screen.tracks[0]);
  expect(connection.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":true}',
  );
  const newcomer = await peer('newcomer');
  expect(newcomer.lanes[2].sender.track).toBe(screen.tracks[0]);
  screen.tracks[0].dispatchEvent(new Event('ended'));
  await settle();
  expect(screen.release).toHaveBeenCalledOnce();
  expect(screenNative.stopScreenAudio).toHaveBeenCalled();
  expect(media.snapshot.screen.status).toBe('off');
  expect(media.snapshot.camera.status).toBe('on');
  expect(connection.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
  expect(newcomer.lanes[2].sender.track).toBeNull();
});

it('receives camera and screen independently, with off and ended removing the correct views', async () => {
  const connection = await peer();
  receive(connection, 1);
  receive(connection, 2);
  connection.channel.receive(true, true);
  expect(media.snapshot.remoteCameraUrls.size).toBe(1);
  expect(media.snapshot.remoteScreenUrls.size).toBe(1);
  connection.channel.receive(true, false);
  expect(media.snapshot.remoteCameraUrls.size).toBe(1);
  expect(media.snapshot.remoteScreenUrls.size).toBe(0);
  connection.channel.receive(true, true);
  connection.lanes[2].receiver.track.readyState = 'ended';
  connection.lanes[2].receiver.track.dispatchEvent(new Event('ended'));
  expect(media.snapshot.remoteScreenUrls.size).toBe(0);
  expect(media.snapshot.remoteCameraUrls.size).toBe(1);
  media.close();
  expect(
    Stream.instances
      .filter(s => s !== capture)
      .every(s => s.release.mock.calls[0]?.[0] === false),
  ).toBe(true);
});

it.each(['cancel', 'close'] as const)(
  'releases a late screen after %s without publishing it',
  async action => {
    const connection = await peer();
    let finish!: (stream: Stream) => void;
    const screen = screenStream();
    native.display.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    media.setScreen(true, false);
    await settle();
    expect(screenNative.startScreenAudio).toHaveBeenCalledWith(expect.any(String), false);
    if (action === 'close') media.close();
    else media.setScreen(false, false);
    expect(screenNative.stopScreenAudio).toHaveBeenCalled();
    finish(screen);
    await settle();
    expect(screen.tracks[0].stop).toHaveBeenCalledOnce();
    expect(screen.release).toHaveBeenCalledOnce();
    expect(connection.lanes[2].sender.replaceTrack).not.toHaveBeenCalledWith(
      screen.tracks[0],
    );
    expect(media.keepsCallAlive).toBe(false);
  },
);

it('does not open the system picker if cancellation wins foreground service startup', async () => {
  let finish!: () => void;
  screenNative.startScreenAudio.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  media.setScreen(true, true);
  media.setScreen(false, true);
  finish();
  await settle();
  expect(native.display).not.toHaveBeenCalled();
  expect(media.snapshot.screen.status).toBe('off');
});

it('keeps camera on when screen permission or sender publication fails', async () => {
  const connection = await peer();
  media.setCamera(true, rtc);
  await settle();
  native.display.mockRejectedValueOnce(new Error('NotAllowedError'));
  media.setScreen(true, true);
  await settle();
  expect(media.snapshot.screenError).toContain('consentimiento');
  expect(media.snapshot.camera.status).toBe('on');
  const screen = screenStream();
  connection.lanes[2].sender.replaceTrack.mockRejectedValueOnce(
    new Error('native failure'),
  );
  media.setScreen(true, true);
  await settle();
  expect(screen.tracks[0].stop).toHaveBeenCalledOnce();
  expect(media.snapshot.camera.status).toBe('on');
  expect(media.snapshot.screenError).toContain('enviar');
});

it('requires the rebuilt native module and retires both sources if display-state delivery is lost', async () => {
  media.prepare(rtc);
  media.setScreen(true, true);
  await settle();
  expect(native.display).not.toHaveBeenCalled();
  expect(media.snapshot.screenError).toContain('APK');
  media.prepare(rtc, screenNative);
  const connection = await peer();
  const screen = screenStream();
  media.setCamera(true, rtc);
  media.setScreen(true, true);
  await settle();
  connection.channel.onclose?.();
  await settle();
  expect(camera.stop).toHaveBeenCalledOnce();
  expect(screen.tracks[0].stop).toHaveBeenCalledOnce();
  expect(connection.lanes[0].sender.replaceTrack).not.toHaveBeenCalled();
});

it('fails before the picker when native foreground audio is unavailable', async () => {
  screenNative.startScreenAudio.mockRejectedValueOnce(new Error('service denied'));
  media.setCamera(true, rtc);
  media.setScreen(true, true);
  await settle();
  expect(native.display).not.toHaveBeenCalled();
  expect(media.snapshot.camera.status).toBe('on');
  expect(media.snapshot.screenError).toBeDefined();
  expect(screenNative.stopScreenAudio).toHaveBeenCalledWith(
    screenNative.startScreenAudio.mock.calls[0][0],
  );
});

it('upgrades the active audio lease before a listener opens a newly permitted microphone', async () => {
  screenStream();
  media.setScreen(true, false);
  await settle();
  const lease = screenNative.startScreenAudio.mock.calls[0][0];
  await media.prepareMicrophone();
  expect(screenNative.startScreenAudio).toHaveBeenLastCalledWith(lease, true);
  expect(native.display).toHaveBeenCalledOnce();
  expect(media.snapshot.screen.status).toBe('on');
});

it('keeps a replacement screen when an old newcomer attachment fails', async () => {
  native.display.mockResolvedValueOnce(new Stream([new Track()]));
  media.setScreen(true, false);
  await settle();
  expect(media.snapshot.screen.status).toBe('on');
  const connection = new Peer();
  let rejectOld!: (error: Error) => void;
  connection.lanes[2].sender.replaceTrack.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectOld = reject;
      }),
  );
  media.addPeer('new', connection as unknown as RTCPeerConnection, true);
  const negotiation = media.negotiated('new', false);
  await settle();
  expect(rejectOld).toBeTypeOf('function');
  media.setScreen(false, false);
  const replacement = new Stream([new Track()]);
  native.display.mockResolvedValueOnce(replacement);
  media.setScreen(true, false);
  await settle();
  expect(media.snapshot.screen.status).toBe('starting');
  const stoppedServices = screenNative.stopScreenAudio.mock.calls.length;
  rejectOld(new Error('old replacement failed'));
  await negotiation;
  await settle();
  expect(media.snapshot.screen.status).toBe('on');
  expect(replacement.tracks[0].readyState).toBe('live');
  expect(connection.lanes[2].sender.track).toBe(replacement.tracks[0]);
  expect(media.snapshot.screenError).toBeUndefined();
  expect(screenNative.stopScreenAudio).toHaveBeenCalledTimes(stoppedServices);
});

it('waits for initial audio service startup before upgrading microphone access', async () => {
  screenStream();
  let finish!: () => void;
  screenNative.startScreenAudio.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  let finishUpgrade!: () => void;
  screenNative.startScreenAudio.mockReturnValueOnce(
    new Promise(resolve => {
      finishUpgrade = resolve;
    }),
  );
  media.setScreen(true, false);
  const preparing = media.prepareMicrophone();
  await settle();
  expect(screenNative.startScreenAudio).toHaveBeenCalledOnce();
  finish();
  await settle();
  expect(native.display).not.toHaveBeenCalled();
  finishUpgrade();
  await preparing;
  await settle();
  const lease = screenNative.startScreenAudio.mock.calls[0][0];
  expect(screenNative.startScreenAudio).toHaveBeenLastCalledWith(lease, true);
  expect(media.snapshot.screen.status).toBe('on');
});

it.each(['stop', 'close'] as const)(
  'keeps retired service upgrades harmless after %s',
  async action => {
    native.display.mockResolvedValueOnce(new Stream([new Track()]));
    media.setScreen(true, false);
    await settle();
    let rejectUpgrade!: (error: Error) => void;
    screenNative.startScreenAudio.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectUpgrade = reject;
      }),
    );
    const preparing = media.prepareMicrophone();
    const result = preparing.then(
      () => 'resolved',
      () => 'rejected',
    );
    await settle();
    screenNative.stopScreenAudio.mockImplementationOnce(() =>
      rejectUpgrade(new Error('screen_cancelled')),
    );
    if (action === 'stop') media.setScreen(false, false);
    else media.close();
    await settle();
    expect(await result).toBe('resolved');
  },
);
