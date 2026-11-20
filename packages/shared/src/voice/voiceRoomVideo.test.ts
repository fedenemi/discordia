import { describe, expect, it, vi } from 'vitest';

import { VoiceRoomPeers, type VoiceRoomMedia } from './voiceRoomPeers';
import { VoiceRoomVideo } from './voiceRoomVideo';
import { VOICE_VIDEO_STATE_CHANNEL } from './voiceVideo';
import type { CallVideoLane } from './voiceVideoLink';

class Track extends EventTarget {
  readyState = 'live';
  constructor(readonly kind = 'video') {
    super();
  }
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function capture(track: Track) {
  return {
    getTracks: () => [track],
    onEnded: () => () => undefined,
    release: vi.fn(),
  };
}

function lane(kind: string, mid: string): CallVideoLane<Track> {
  const sender = {
    track: null as Track | null,
    replaceTrack: vi.fn(async (track: Track | null) => {
      sender.track = track;
    }),
  };
  return {
    mid,
    direction: 'sendrecv',
    currentDirection: 'sendrecv',
    receiver: { track: { kind } },
    sender,
  };
}

/** A peer with audio only; video lanes appear when the offerer reserves them. */
function fakePeer(withVideo = false) {
  const lanes = [lane('audio', '0')];
  if (withVideo) lanes.push(lane('video', '1'), lane('video', '2'));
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

function channel() {
  return {
    label: VOICE_VIDEO_STATE_CHANNEL,
    ordered: true,
    maxRetransmits: null,
    maxPacketLifeTime: null,
    readyState: 'open',
    send: vi.fn(),
  };
}

function room() {
  const camera = new Track();
  const screen = new Track();
  const video = new VoiceRoomVideo<Track>({
    camera: async () => capture(camera),
    screen: async () => capture(screen),
  });
  return { video, camera, screen };
}

function connect(video: VoiceRoomVideo<Track>, id: string) {
  const peer = fakePeer();
  const wiring = video.addPeer(id, peer);
  const state = channel();
  wiring.prepare(true);
  wiring.attachChannel(state);
  wiring.connected();
  return { peer, wiring, state };
}

describe('voice room video', () => {
  it('sends one camera to every connected participant', async () => {
    const { video, camera } = room();
    const ana = connect(video, 'ana');
    const beto = connect(video, 'beto');

    video.toggle('camera');
    await flush();

    expect(video.getSnapshot().local.camera).toMatchObject({
      status: 'on',
      track: camera,
    });
    expect(ana.peer.lanes[1].sender.track).toBe(camera);
    expect(beto.peer.lanes[1].sender.track).toBe(camera);
    expect(ana.state.send).toHaveBeenLastCalledWith(
      '{"camera":true,"screen":false}',
    );

    video.toggle('camera');
    await flush();
    expect(camera.stop).toHaveBeenCalled();
    expect(ana.peer.lanes[1].sender.track).toBeNull();
    expect(beto.state.send).toHaveBeenLastCalledWith(
      '{"camera":false,"screen":false}',
    );
  });

  it('starts with nobody connected and sends to whoever connects later', async () => {
    const { video, screen } = room();
    video.toggle('screen');
    await flush();
    expect(video.getSnapshot().local.screen.status).toBe('on');

    const late = connect(video, 'late');
    await flush();
    expect(late.peer.lanes[2].sender.track).toBe(screen);
    expect(late.state.send).toHaveBeenLastCalledWith(
      '{"camera":false,"screen":true}',
    );
  });

  it('keeps the source on when one participant negotiated no video', async () => {
    const { video, camera } = room();
    const old = fakePeer();
    video.addPeer('old', old).connected();
    const modern = connect(video, 'modern');

    video.toggle('camera');
    await flush();

    expect(video.getSnapshot().local.camera.status).toBe('on');
    expect(old.lanes).toHaveLength(1);
    expect(modern.peer.lanes[1].sender.track).toBe(camera);
  });

  it('shows a remote track only while its owner declares it on', () => {
    const { video } = room();
    const peer = fakePeer(true);
    const wiring = video.addPeer('ana', peer);
    const remote = new Track();
    wiring.answering();
    wiring.remoteTrack('1', remote);
    expect(video.getSnapshot().remote.size).toBe(0);

    wiring.channelMessage('{"camera":true,"screen":false}');
    expect(video.getSnapshot().remote.get('ana')).toEqual({ camera: remote });

    wiring.channelMessage('not json');
    expect(video.getSnapshot().remote.size).toBe(0);
  });

  it('forgets a participant whose peer closes', () => {
    const { video } = room();
    const peer = fakePeer(true);
    const wiring = video.addPeer('ana', peer);
    wiring.answering();
    wiring.remoteTrack('2', new Track());
    wiring.channelMessage('{"camera":false,"screen":true}');
    expect(video.getSnapshot().remote.has('ana')).toBe(true);

    const changed = vi.fn();
    video.subscribe(changed);
    wiring.close();
    expect(video.getSnapshot().remote.size).toBe(0);
    expect(changed).toHaveBeenCalled();
  });

  it('releases captures and refuses new ones once the room closes', async () => {
    const { video, camera } = room();
    connect(video, 'ana');
    video.toggle('camera');
    await flush();

    video.close();
    await flush();
    expect(camera.stop).toHaveBeenCalled();
    expect(video.getSnapshot()).toMatchObject({ available: false });

    video.toggle('screen');
    await flush();
    expect(video.getSnapshot().local.screen.status).toBe('off');
  });
});

describe('voice room peers with video', () => {
  const description = { type: 'offer' as const, sdp: 'v=0' };

  function media(hooks: { prepare: () => void; answering: () => void }) {
    const peer = {
      remoteDescription: null as unknown,
      createOffer: vi.fn(async () => description),
      createAnswer: vi.fn(async () => ({
        type: 'answer' as const,
        sdp: 'v=0',
      })),
      setLocalDescription: vi.fn(async () => undefined),
      setRemoteDescription: vi.fn(async (value: unknown) => {
        peer.remoteDescription = value;
      }),
      addIceCandidate: vi.fn(async () => undefined),
    };
    return {
      peer,
      media: {
        tracks: () => [],
        createPeer: () => ({ peer, ...hooks, close: vi.fn() }),
        setDeafened: () => undefined,
        close: () => undefined,
      } as unknown as VoiceRoomMedia,
    };
  }

  it('reserves lanes before offering', async () => {
    const order: string[] = [];
    const hooks = {
      prepare: vi.fn(() => order.push('prepare')),
      answering: vi.fn(),
    };
    const { peer, media: device } = media(hooks);
    peer.createOffer.mockImplementation(async () => {
      order.push('offer');
      return description;
    });
    new VoiceRoomPeers('a', device, { send: vi.fn() }).reconcile(['a', 'b']);
    await flush();
    expect(order).toEqual(['prepare', 'offer']);
    expect(hooks.answering).not.toHaveBeenCalled();
  });

  it('adopts lanes between the remote offer and the answer', async () => {
    const order: string[] = [];
    const hooks = {
      prepare: vi.fn(),
      answering: vi.fn(() => order.push('answering')),
    };
    const { peer, media: device } = media(hooks);
    peer.setRemoteDescription.mockImplementation(async (value: unknown) => {
      peer.remoteDescription = value;
      order.push('remote');
    });
    peer.createAnswer.mockImplementation(async () => {
      order.push('answer');
      return { type: 'answer' as const, sdp: 'v=0' };
    });
    new VoiceRoomPeers('b', device, { send: vi.fn() }).receive(
      'a',
      'request',
      description,
    );
    await flush();
    expect(order).toEqual(['remote', 'answering', 'answer']);
    expect(hooks.prepare).not.toHaveBeenCalled();
  });
});
