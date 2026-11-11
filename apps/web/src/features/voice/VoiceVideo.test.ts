import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VoiceVideo } from './VoiceVideo';

class Track extends EventTarget {
  kind = 'video';
  readyState = 'live';
  muted = false;
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}
class Stream {
  constructor(readonly tracks: Track[]) {}
  getTracks = () => this.tracks;
  getVideoTracks = () => this.tracks.filter((track) => track.kind === 'video');
}
class Channel {
  label = 'discordia.video-state.v1';
  readyState = 'open';
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  bufferedAmount = 0;
  onopen?: (event: Event) => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 'closed';
    this.onclose?.();
  });
}
function peer(video: VoiceVideo, id = 'peer', negotiate = true) {
  const remote = new Track();
  remote.muted = true;
  const sender = {
    track: null as MediaStreamTrack | null,
    replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
      sender.track = track;
    }),
  };
  const slot = {
    mid: 'camera',
    currentDirection: 'sendrecv',
    receiver: { track: remote },
    sender,
  };
  const screenSender = {
    track: null as MediaStreamTrack | null,
    replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
      screenSender.track = track;
    }),
  };
  const screenRemote = new Track();
  screenRemote.muted = true;
  const slots = {
    camera: slot,
    screen: {
      ...slot,
      mid: 'screen',
      receiver: { track: screenRemote },
      sender: screenSender,
    },
  } as unknown as Parameters<VoiceVideo['negotiated']>[1];
  const channel = new Channel();
  const connection = {
    createDataChannel: vi.fn(() => channel),
    close: vi.fn(),
  };
  video.addPeer(id, connection as unknown as RTCPeerConnection, true);
  if (negotiate) video.negotiated(id, slots);
  return {
    remote,
    sender,
    screenRemote,
    screenSender,
    slots,
    channel,
    connection,
  };
}
const local = () => new Stream([new Track()]);
let capture: ReturnType<typeof vi.fn>;
let displayCapture: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubGlobal('MediaStream', Stream);
  capture = vi.fn(async () => local());
  displayCapture = vi.fn(async () => local());
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: capture, getDisplayMedia: displayCapture },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const started = async (video: VoiceVideo) => {
  video.setCamera(true);
  await vi.waitFor(() => expect(video.snapshot.camera.status).toBe('on'));
};

it('captures only on explicit action, publishes camera only, and detaches without closing audio peers', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video);
  expect(capture).not.toHaveBeenCalled();
  await started(video);
  expect(capture).toHaveBeenCalledExactlyOnceWith({
    audio: false,
    video: true,
  });
  const track = video.snapshot.camera.track;
  expect(a.sender.track).toBe(track);
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":false}',
  );
  video.setCamera(false);
  expect(track?.readyState).toBe('ended');
  expect(video.snapshot.localCamera).toBeUndefined();
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":false,"screen":false}',
  );
  await vi.waitFor(() => expect(a.sender.track).toBeNull());
  expect(a.connection.close).not.toHaveBeenCalled();
  video.close();
});

it('associates an early receiver after negotiation and hides off, muted, malformed and ended video', () => {
  const changed = vi.fn();
  const video = new VoiceVideo(changed);
  const a = peer(video, 'peer', false);
  a.channel.onmessage?.({ data: '{"camera":true,"screen":false}' });
  a.remote.muted = false;
  expect(video.snapshot.remoteCameras.size).toBe(0);
  video.negotiated('peer', a.slots);
  expect(video.snapshot.remoteCameras.get('peer')?.getVideoTracks()[0]).toBe(
    a.remote,
  );
  a.remote.muted = true;
  a.remote.dispatchEvent(new Event('mute'));
  expect(video.snapshot.remoteCameras.size).toBe(0);
  a.remote.muted = false;
  a.remote.dispatchEvent(new Event('unmute'));
  expect(video.snapshot.remoteCameras.size).toBe(1);
  for (const data of [
    '{"camera":false,"screen":true}',
    'invalid',
    '{"camera":true,"screen":false,"user":"other"}',
  ]) {
    a.channel.onmessage?.({ data });
    expect(video.snapshot.remoteCameras.size).toBe(0);
  }
  a.channel.onmessage?.({ data: '{"camera":true,"screen":false}' });
  a.remote.stop();
  a.remote.dispatchEvent(new Event('ended'));
  expect(video.snapshot.remoteCameras.size).toBe(0);
  const calls = changed.mock.calls.length;
  video.removePeer('peer');
  a.remote.dispatchEvent(new Event('unmute'));
  expect(changed).toHaveBeenCalledTimes(calls);
  video.close();
});

it('attaches the current camera for a newcomer only after its data channel opens', async () => {
  const video = new VoiceVideo(vi.fn());
  await started(video);
  const a = peer(video, 'newcomer', false);
  a.channel.readyState = 'connecting';
  video.negotiated('newcomer', a.slots);
  await Promise.resolve();
  expect(a.sender.replaceTrack).not.toHaveBeenCalled();
  a.channel.readyState = 'open';
  a.channel.onopen?.(new Event('open'));
  await vi.waitFor(() =>
    expect(a.sender.track).toBe(video.snapshot.camera.track),
  );
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":false}',
  );
  video.close();
});

it('keeps legacy audio-only peers connected and never transmits video without a negotiated lane', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video, 'legacy', false);
  await started(video);
  expect(a.sender.replaceTrack).not.toHaveBeenCalled();
  expect(a.connection.close).not.toHaveBeenCalled();
  video.close();
});

it('handles denied permission without closing the peer, and lets the user explicitly retry', async () => {
  capture.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  const video = new VoiceVideo(vi.fn());
  const a = peer(video);
  video.setCamera(true);
  await vi.waitFor(() => expect(video.snapshot.camera.status).toBe('error'));
  expect(video.snapshot.cameraError).toContain('permiso');
  expect(a.connection.close).not.toHaveBeenCalled();
  await started(video);
  video.close();
});

it.each(['stop', 'close'] as const)(
  'releases a late permission result after %s and prevents duplicate dialogs',
  async (action) => {
    let resolve!: (stream: Stream) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<Stream>((done) => {
          resolve = done;
        }),
    );
    const changed = vi.fn();
    const video = new VoiceVideo(changed);
    const a = peer(video);
    video.setCamera(true);
    video.setCamera(true);
    expect(capture).toHaveBeenCalledOnce();
    if (action === 'close') video.close();
    else video.setCamera(false);
    const changes = changed.mock.calls.length;
    const late = local();
    resolve(late);
    await vi.waitFor(() => expect(late.tracks[0].stop).toHaveBeenCalledOnce());
    expect(
      a.sender.replaceTrack.mock.calls.every(([track]) => track === null),
    ).toBe(true);
    expect(video.snapshot.localCamera).toBeUndefined();
    if (action === 'close') expect(changed).toHaveBeenCalledTimes(changes);
    video.close();
  },
);

it('stops capture and already published copies when one peer rejects replacement', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video, 'a');
  const b = peer(video, 'b');
  b.sender.replaceTrack.mockRejectedValueOnce(new Error('codec envelope'));
  const acquired = local();
  capture.mockResolvedValueOnce(acquired);
  video.setCamera(true);
  await vi.waitFor(() => expect(video.snapshot.camera.status).toBe('error'));
  expect(acquired.tracks[0].readyState).toBe('ended');
  expect(a.sender.track).toBeNull();
  expect(a.connection.close).not.toHaveBeenCalled();
  video.close();
});

it.each(['close', 'error', 'backpressure'] as const)(
  'stops camera and hides remote video on channel %s, preserving the peer',
  async (failure) => {
    const video = new VoiceVideo(vi.fn());
    const a = peer(video);
    await started(video);
    const track = video.snapshot.camera.track;
    a.remote.muted = false;
    a.channel.onmessage?.({ data: '{"camera":true,"screen":false}' });
    expect(video.snapshot.remoteCameras.size).toBe(1);
    if (failure === 'close') a.channel.close();
    else if (failure === 'error') a.channel.onerror?.();
    else {
      a.channel.bufferedAmount = 1025;
      video.setCamera(false);
    }
    expect(track?.readyState).toBe('ended');
    expect(video.snapshot.remoteCameras.size).toBe(0);
    expect(a.connection.close).not.toHaveBeenCalled();
    expect(video.snapshot.cameraError).toContain('audio');
    await vi.waitFor(() => expect(a.sender.track).toBeNull());
    video.close();
  },
);

it('reacts to the operating system ending capture and retires its ended listener', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video);
  await started(video);
  const track = video.snapshot.camera.track as unknown as Track;
  track.readyState = 'ended';
  track.dispatchEvent(new Event('ended'));
  expect(video.snapshot.camera.status).toBe('off');
  await vi.waitFor(() => expect(a.sender.track).toBeNull());
  await started(video);
  track.dispatchEvent(new Event('ended'));
  expect(video.snapshot.camera.status).toBe('on');
  video.close();
});

it('orders newcomer attachment before stop and a newer capture, without reviving the stopped source', async () => {
  const video = new VoiceVideo(vi.fn());
  await started(video);
  const old = video.snapshot.camera.track;
  const a = peer(video, 'peer', false);
  let resolve!: () => void;
  a.sender.replaceTrack.mockImplementationOnce(async (track) => {
    await new Promise<void>((done) => {
      resolve = done;
    });
    a.sender.track = track;
  });
  video.negotiated('peer', a.slots);
  await vi.waitFor(() => expect(a.sender.replaceTrack).toHaveBeenCalledOnce());
  video.setCamera(false);
  video.setCamera(true);
  expect(old?.readyState).toBe('ended');
  resolve();
  await vi.waitFor(() => expect(video.snapshot.camera.status).toBe('on'));
  expect(a.sender.track).toBe(video.snapshot.camera.track);
  expect(a.sender.track).not.toBe(old);
  expect(a.sender.replaceTrack).toHaveBeenLastCalledWith(
    video.snapshot.camera.track,
  );
  video.close();
});

it('ignores a departed peer failure instead of stopping the remaining camera', async () => {
  const video = new VoiceVideo(vi.fn());
  await started(video);
  const a = peer(video, 'departing', false);
  let reject!: (error: Error) => void;
  a.sender.replaceTrack.mockImplementationOnce(
    () =>
      new Promise<void>((_, failed) => {
        reject = failed;
      }),
  );
  video.negotiated('departing', a.slots);
  await vi.waitFor(() => expect(a.sender.replaceTrack).toHaveBeenCalledOnce());
  video.removePeer('departing');
  reject(new Error('closed peer'));
  await Promise.resolve();
  await Promise.resolve();
  expect(video.snapshot.camera.status).toBe('on');
  expect(video.snapshot.camera.track?.readyState).toBe('live');
  video.close();
});

it('does not let a late failed newcomer attachment cancel a newer explicit camera attempt', async () => {
  const video = new VoiceVideo(vi.fn());
  await started(video);
  const a = peer(video, 'peer', false);
  let reject!: (error: Error) => void;
  a.sender.replaceTrack.mockImplementationOnce(
    () =>
      new Promise<void>((_, failed) => {
        reject = failed;
      }),
  );
  video.negotiated('peer', a.slots);
  await vi.waitFor(() => expect(a.sender.replaceTrack).toHaveBeenCalledOnce());
  video.setCamera(false);
  video.setCamera(true);
  await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
  reject(new Error('old publication failed'));
  await vi.waitFor(() => expect(video.snapshot.camera.status).toBe('on'));
  expect(a.sender.track).toBe(video.snapshot.camera.track);
  expect(video.snapshot.cameraError).toBeUndefined();
  video.close();
});

const shared = async (video: VoiceVideo) => {
  video.setScreen(true);
  await vi.waitFor(() => expect(video.snapshot.screen.status).toBe('on'));
};

it('captures screen only on demand and stops it without changing an active camera', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video);
  await started(video);
  const camera = video.snapshot.camera.track;
  expect(displayCapture).not.toHaveBeenCalled();
  await shared(video);
  expect(displayCapture).toHaveBeenCalledExactlyOnceWith({
    video: true,
    audio: false,
  });
  expect(a.screenSender.track).toBe(video.snapshot.screen.track);
  expect(a.sender.track).toBe(camera);
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":true}',
  );
  const screen = video.snapshot.screen.track;
  video.setScreen(false);
  expect(screen?.readyState).toBe('ended');
  expect(video.snapshot.localScreen).toBeUndefined();
  expect(camera?.readyState).toBe('live');
  expect(a.sender.track).toBe(camera);
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":false}',
  );
  await vi.waitFor(() => expect(a.screenSender.track).toBeNull());
  await shared(video);
  video.setCamera(false);
  expect(video.snapshot.screen.track?.readyState).toBe('live');
  expect(a.connection.close).not.toHaveBeenCalled();
  video.close();
});

it('uses the screen MID and hides only that screen when the browser stops sharing', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video);
  a.remote.muted = a.screenRemote.muted = false;
  a.channel.onmessage?.({ data: '{"camera":true,"screen":true}' });
  expect(video.snapshot.remoteScreens.get('peer')?.getVideoTracks()[0]).toBe(
    a.screenRemote,
  );
  expect(video.snapshot.remoteCameras.get('peer')?.getVideoTracks()[0]).toBe(
    a.remote,
  );
  a.channel.onmessage?.({ data: '{"camera":true,"screen":false}' });
  expect(video.snapshot.remoteScreens.size).toBe(0);
  expect(video.snapshot.remoteCameras.size).toBe(1);
  await started(video);
  await shared(video);
  const screen = video.snapshot.screen.track as unknown as Track;
  screen.readyState = 'ended';
  screen.dispatchEvent(new Event('ended'));
  expect(video.snapshot.screen.status).toBe('off');
  expect(video.snapshot.camera.status).toBe('on');
  await vi.waitFor(() => expect(a.screenSender.track).toBeNull());
  await shared(video);
  screen.dispatchEvent(new Event('ended'));
  expect(video.snapshot.screen.status).toBe('on');
  video.close();
});

it.each(['cancel', 'unsupported'] as const)(
  'keeps camera and peers alive after screen picker %s',
  async (reason) => {
    const video = new VoiceVideo(vi.fn());
    const a = peer(video);
    await started(video);
    if (reason === 'cancel')
      displayCapture.mockRejectedValueOnce(
        new DOMException('cancel', 'NotAllowedError'),
      );
    else
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        configurable: true,
        value: undefined,
      });
    video.setScreen(true);
    await vi.waitFor(() => expect(video.snapshot.screen.status).toBe('error'));
    expect(video.snapshot.camera.status).toBe('on');
    expect(video.snapshot.screenError).toContain('No se inició');
    expect(a.connection.close).not.toHaveBeenCalled();
    expect(a.screenSender.track).toBeNull();
    video.close();
  },
);

it.each(['stop', 'close'] as const)(
  'discards a late picker result after %s without opening duplicate pickers',
  async (action) => {
    let resolve!: (stream: Stream) => void;
    displayCapture.mockImplementationOnce(
      () =>
        new Promise<Stream>((done) => {
          resolve = done;
        }),
    );
    const video = new VoiceVideo(vi.fn());
    const a = peer(video);
    await started(video);
    video.setScreen(true);
    video.setScreen(true);
    expect(displayCapture).toHaveBeenCalledOnce();
    if (action === 'close') video.close();
    else video.setScreen(false);
    const late = local();
    resolve(late);
    await vi.waitFor(() => expect(late.tracks[0].readyState).toBe('ended'));
    expect(video.snapshot.localScreen).toBeUndefined();
    expect(
      a.screenSender.replaceTrack.mock.calls.every(([track]) => track === null),
    ).toBe(true);
    video.close();
  },
);

it('gives newcomers both active sources and releases both when the state channel is lost', async () => {
  const video = new VoiceVideo(vi.fn());
  await started(video);
  await shared(video);
  const camera = video.snapshot.camera.track;
  const screen = video.snapshot.screen.track;
  const a = peer(video, 'new', false);
  a.channel.readyState = 'connecting';
  video.negotiated('new', a.slots);
  expect(a.screenSender.replaceTrack).not.toHaveBeenCalled();
  a.channel.readyState = 'open';
  a.channel.onopen?.(new Event('open'));
  await vi.waitFor(() => expect(a.screenSender.track).toBe(screen));
  expect(a.sender.track).toBe(camera);
  expect(a.channel.send).toHaveBeenLastCalledWith(
    '{"camera":true,"screen":true}',
  );
  a.channel.close();
  expect(screen?.readyState).toBe('ended');
  expect(camera?.readyState).toBe('ended');
  expect(a.connection.close).not.toHaveBeenCalled();
  video.close();
});

it('cleans up partially published screen on failure while camera stays on', async () => {
  const video = new VoiceVideo(vi.fn());
  const a = peer(video, 'a');
  const b = peer(video, 'b');
  await started(video);
  const camera = video.snapshot.camera.track;
  b.screenSender.replaceTrack.mockRejectedValueOnce(
    new Error('codec envelope'),
  );
  video.setScreen(true);
  await vi.waitFor(() => expect(video.snapshot.screen.status).toBe('error'));
  expect(a.screenSender.track).toBeNull();
  expect(a.sender.track).toBe(camera);
  expect(camera?.readyState).toBe('live');
  expect(video.snapshot.cameraError).toBeUndefined();
  video.close();
});
