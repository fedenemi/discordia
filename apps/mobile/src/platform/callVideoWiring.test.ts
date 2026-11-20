import { VOICE_VIDEO_STATE_CHANNEL } from '@discordia/shared';
import { describe, expect, it, vi } from 'vitest';

import { wireCallVideo, type CallVideoSink, type WiredChannel } from './callVideoWiring';

type Track = { kind: string; id: string };
type Handler = (event: never) => void;

function fakeChannel(label = VOICE_VIDEO_STATE_CHANNEL) {
  const handlers = new Map<string, Handler>();
  const channel = {
    label,
    ordered: true,
    readyState: 'connecting',
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  const fire = (type: string, event: unknown = {}) =>
    handlers.get(type)?.(event as never);
  return { channel: channel as unknown as WiredChannel & typeof channel, fire };
}

function fakePeer() {
  const handlers = new Map<string, Handler>();
  const created = fakeChannel();
  const peer = {
    createDataChannel: vi.fn(() => created.channel),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  const fire = (type: string, event: unknown) => handlers.get(type)?.(event as never);
  return { peer, created, fire };
}

function sink(accept = true) {
  return {
    prepare: vi.fn(),
    attachChannel: vi.fn(() => accept),
    channelOpen: vi.fn(),
    channelMessage: vi.fn(),
    remoteTrack: vi.fn(),
  } satisfies CallVideoSink<Track>;
}

describe('wireCallVideo', () => {
  it('opens the state channel only for the offerer and forwards its events', () => {
    const video = sink();
    const { peer, created } = fakePeer();
    const prepare = wireCallVideo<Track, WiredChannel>(video, peer);

    prepare(true);
    expect(video.prepare).toHaveBeenCalledWith(true);
    expect(peer.createDataChannel).toHaveBeenCalledWith(VOICE_VIDEO_STATE_CHANNEL, {
      ordered: true,
    });
    expect(video.attachChannel).toHaveBeenCalledWith(created.channel);
    created.fire('open');
    created.fire('message', { data: '{"camera":true,"screen":false}' });
    expect(video.channelOpen).toHaveBeenCalledTimes(1);
    expect(video.channelMessage).toHaveBeenCalledWith('{"camera":true,"screen":false}');
  });

  it('lets the answerer adopt the channel the offerer opened', () => {
    const video = sink();
    const { peer, fire } = fakePeer();
    const prepare = wireCallVideo<Track, WiredChannel>(video, peer);
    prepare(false);
    expect(peer.createDataChannel).not.toHaveBeenCalled();

    const incoming = fakeChannel();
    fire('datachannel', { channel: incoming.channel });
    fire('datachannel', {});
    expect(video.attachChannel).toHaveBeenCalledTimes(1);
    incoming.fire('open');
    expect(video.channelOpen).toHaveBeenCalledTimes(1);
  });

  it('closes a channel the owner rejects and never listens to it', () => {
    const video = sink(false);
    const { peer, fire } = fakePeer();
    wireCallVideo<Track, WiredChannel>(video, peer);
    const stray = fakeChannel('other');
    fire('datachannel', { channel: stray.channel });
    expect(stray.channel.close).toHaveBeenCalledTimes(1);
    stray.fire('message', { data: 'x' });
    expect(video.channelMessage).not.toHaveBeenCalled();
  });

  it('forwards remote video tracks by MID and ignores audio', () => {
    const video = sink();
    const { peer, fire } = fakePeer();
    wireCallVideo<Track, WiredChannel>(video, peer);
    const camera = { kind: 'video', id: 'v' };
    fire('track', { track: camera, transceiver: { mid: '1' } });
    fire('track', { track: camera });
    fire('track', { track: { kind: 'audio', id: 'a' }, transceiver: { mid: '0' } });
    fire('track', {});
    expect(video.remoteTrack.mock.calls).toEqual([
      ['1', camera],
      [null, camera],
    ]);
  });
});
