import { VOICE_VIDEO_STATE_CHANNEL, type CallVideoChannel } from '@discordia/shared';

/** The part of the shared call video owner that peer events are forwarded to. */
export type CallVideoSink<Track> = {
  prepare(offerer: boolean): void;
  attachChannel(channel: CallVideoChannel): boolean;
  channelOpen(): void;
  channelMessage(data: unknown): void;
  remoteTrack(mid: string | null, track: Track): void;
};

type Listener<Event> = (event: Event) => void;

/** A state data channel as the native library exposes it. */
export type WiredChannel = CallVideoChannel & {
  addEventListener(type: 'open', listener: Listener<unknown>): void;
  addEventListener(type: 'message', listener: Listener<{ data?: unknown }>): void;
  close(): void;
};

type ChannelEvent<Channel> = { channel?: Channel };
type TrackEvent<Track> = {
  track?: (Track & { kind: string }) | null;
  transceiver?: { mid: string | null } | null;
};

/** The peer surface video needs, kept structural so tests can fake it. */
export type WiredPeer<Track, Channel extends WiredChannel> = {
  createDataChannel(label: string, init: { ordered: true }): Channel;
  addEventListener(type: 'datachannel', listener: Listener<ChannelEvent<Channel>>): void;
  addEventListener(type: 'track', listener: Listener<TrackEvent<Track>>): void;
};

/**
 * Forward a native peer's data-channel and track events to the shared call
 * video owner, which decides lanes, state and what is shown. Returns the
 * `prepare` step of the call device: the offerer opens the state channel before
 * its offer so the channel belongs to the first negotiation, and the answerer
 * receives it through `datachannel`.
 *
 * A channel the owner rejects (wrong label, unreliable, or a second one) is
 * closed at once so a peer cannot keep an unexpected channel open. Audio tracks
 * are ignored here: the native engine already plays them.
 */
export function wireCallVideo<Track, Channel extends WiredChannel>(
  video: CallVideoSink<Track>,
  peer: WiredPeer<Track, Channel>,
): (offerer: boolean) => void {
  const adopt = (channel: Channel) => {
    if (!video.attachChannel(channel)) {
      channel.close();
      return;
    }
    channel.addEventListener('open', () => video.channelOpen());
    channel.addEventListener('message', event => video.channelMessage(event.data));
  };
  peer.addEventListener('datachannel', event => {
    if (event.channel) adopt(event.channel);
  });
  peer.addEventListener('track', event => {
    if (event.track?.kind !== 'video') return;
    video.remoteTrack(event.transceiver?.mid ?? null, event.track);
  });
  return offerer => {
    video.prepare(offerer);
    if (offerer) {
      adopt(peer.createDataChannel(VOICE_VIDEO_STATE_CHANNEL, { ordered: true }));
    }
  };
}
