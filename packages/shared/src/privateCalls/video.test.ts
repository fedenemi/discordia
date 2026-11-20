import { describe, expect, it, vi } from 'vitest';

import { VOICE_VIDEO_STATE_CHANNEL } from '../voice/voiceVideo';
import { PrivateCallAudio } from './audio';
import { deviceFixture } from './fixtures.test-support';
import { PrivateCallVideo, type CallVideoLane } from './video';

class Track extends EventTarget {
  readyState = 'live';
  constructor(readonly kind = 'video') {
    super();
  }
  stop = vi.fn(() => {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  });
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function capture(track: Track) {
  return {
    getTracks: () => [track],
    onEnded: (listener: () => void) => {
      track.addEventListener('ended', listener);
      return () => track.removeEventListener('ended', listener);
    },
    release: vi.fn(),
  };
}

function lane(kind: string, mid: string | null): CallVideoLane<Track> {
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
    receiver: { track: { kind } },
    sender,
  };
}

/** A peer whose audio lane exists and whose video lanes appear on demand. */
function fakePeer(answererLanes = false) {
  const lanes = [lane('audio', '0')];
  if (answererLanes) lanes.push(lane('video', '1'), lane('video', '2'));
  return {
    lanes,
    addTransceiver: vi.fn(() => {
      const next = lane('video', String(lanes.length));
      lanes.push(next);
      return next;
    }),
    getTransceivers: () => lanes,
  };
}

function channel(patch: Record<string, unknown> = {}) {
  return {
    label: VOICE_VIDEO_STATE_CHANNEL,
    ordered: true,
    maxRetransmits: null,
    maxPacketLifeTime: null,
    readyState: 'open',
    send: vi.fn(),
    ...patch,
  };
}

function offerer() {
  const peer = fakePeer();
  const camera = new Track();
  const screen = new Track();
  const video = new PrivateCallVideo<Track>(peer, {
    camera: async () => capture(camera),
    screen: async () => capture(screen),
  });
  video.prepare(true);
  return { peer, video, camera, screen };
}

describe('private call video', () => {
  it('reserves lanes as offerer and publishes a camera without renegotiating', async () => {
    const { peer, video, camera } = offerer();
    const state = channel();
    const changed = vi.fn();
    const stop = video.subscribe(changed);
    expect(peer.addTransceiver).toHaveBeenCalledTimes(2);
    expect(video.attachChannel(state)).toBe(true);
    expect(video.attachChannel(channel())).toBe(false);

    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera.status).toBe('off');

    video.connected();
    expect(video.getSnapshot()).toMatchObject({
      available: true,
      kinds: ['camera', 'screen'],
    });
    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera).toMatchObject({
      status: 'on',
      track: camera,
    });
    expect(peer.lanes[1].sender.track).toBe(camera);
    expect(state.send).toHaveBeenLastCalledWith(
      '{"camera":true,"screen":false}',
    );

    video.toggle('camera');
    await flush();
    expect(camera.stop).toHaveBeenCalled();
    expect(peer.lanes[1].sender.track).toBeNull();
    expect(state.send).toHaveBeenLastCalledWith(
      '{"camera":false,"screen":false}',
    );
    expect(changed).toHaveBeenCalled();
    stop();
  });

  it('stops sharing when the browser ends the capture', async () => {
    const { video, screen } = offerer();
    video.connected();
    video.toggle('screen');
    await flush();
    expect(video.getSnapshot().local.screen.status).toBe('on');
    screen.readyState = 'ended';
    screen.dispatchEvent(new Event('ended'));
    await flush();
    expect(video.getSnapshot().local.screen.status).toBe('off');
  });

  it('adopts the offer lanes as answerer and shows remote video only while declared on', () => {
    const peer = fakePeer(true);
    const video = new PrivateCallVideo<Track>(peer, {});
    const remote = new Track();
    // The track arrives while the offer is applied, before lanes are adopted.
    video.remoteTrack('2', remote);
    video.remoteTrack(null, remote);
    video.remoteTrack('0', new Track('audio'));
    video.prepare(false);
    expect(peer.addTransceiver).not.toHaveBeenCalled();
    video.answering();
    expect(peer.lanes[1].direction).toBe('sendrecv');
    video.connected();
    expect(video.getSnapshot()).toMatchObject({ available: true, kinds: [] });
    expect(video.getSnapshot().remote).toEqual({});

    video.channelMessage('{"camera":false,"screen":true}');
    expect(video.getSnapshot().remote).toEqual({ screen: remote });
    video.channelMessage('{"camera":"yes"}');
    expect(video.getSnapshot().remote).toEqual({});

    video.toggle('camera');
    expect(video.getSnapshot().local.camera.status).toBe('off');
  });

  it('reports video unavailable against an audio-only peer', async () => {
    const { peer, video } = offerer();
    peer.lanes.forEach((item) =>
      Object.assign(item, { currentDirection: 'recvonly' }),
    );
    video.connected();
    expect(video.getSnapshot().available).toBe(false);

    const none = new PrivateCallVideo<Track>(fakePeer(), {
      camera: async () => capture(new Track()),
    });
    none.answering();
    none.connected();
    expect(none.getSnapshot().available).toBe(false);
  });

  it('announces state when the channel opens and survives a failing send', async () => {
    const { video } = offerer();
    const state = channel({ readyState: 'connecting' });
    expect(video.attachChannel(channel({ ordered: false }))).toBe(false);
    video.attachChannel(state);
    expect(state.send).not.toHaveBeenCalled();
    state.readyState = 'open';
    video.channelOpen();
    expect(state.send).toHaveBeenCalledWith('{"camera":false,"screen":false}');
    state.send.mockImplementation(() => {
      throw new Error('closing');
    });
    video.connected();
    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera.status).toBe('on');
  });

  it('releases captures and ignores late events after close', async () => {
    const { video, camera } = offerer();
    video.connected();
    video.toggle('camera');
    await flush();
    video.close();
    video.close();
    expect(camera.stop).toHaveBeenCalled();
    expect(video.getSnapshot()).toMatchObject({ available: false, remote: {} });
    video.channelMessage('{"camera":true,"screen":true}');
    video.remoteTrack('1', new Track());
    video.connected();
    video.channelOpen();
    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera.status).toBe('off');
    expect(video.attachChannel(channel())).toBe(false);
  });

  it('marks a failed capture as an error that a retry can clear', async () => {
    const peer = fakePeer();
    const track = new Track();
    const camera = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(capture(track));
    const video = new PrivateCallVideo<Track>(peer, { camera });
    video.prepare(true);
    video.connected();
    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera).toMatchObject({
      status: 'error',
      error: 'capture_failed',
    });
    video.toggle('camera');
    await flush();
    expect(video.getSnapshot().local.camera.status).toBe('on');
  });
});

describe('call audio with video lanes', () => {
  it('lets the answerer adopt lanes between the offer and its answer', async () => {
    const d = deviceFixture();
    const answering = vi.fn();
    const video = {
      subscribe: () => () => undefined,
      getSnapshot: vi.fn(),
      toggle: vi.fn(),
    };
    Object.assign(d.device, { answering, video });
    const audio = new PrivateCallAudio(d.factory, vi.fn(), vi.fn(), vi.fn());
    expect(audio.video).toBeUndefined();
    audio.start(false);
    await flush();
    expect(audio.video).toBe(video);
    audio.receive({ type: 'offer', sdp: 'offer' });
    await flush();
    expect(
      d.peer.setRemoteDescription.mock.invocationCallOrder[0],
    ).toBeLessThan(answering.mock.invocationCallOrder[0]);
    expect(answering.mock.invocationCallOrder[0]).toBeLessThan(
      d.peer.createAnswer.mock.invocationCallOrder[0],
    );
    audio.close();
    expect(audio.video).toBeUndefined();
  });
});
