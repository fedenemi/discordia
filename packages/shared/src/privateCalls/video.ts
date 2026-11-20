import {
  VoiceVideoSource,
  type VoiceVideoCapture,
  type VoiceVideoKind,
  type VoiceVideoSlots,
  type VoiceVideoSnapshot,
  type VoiceVideoTrack,
} from '../voice/voiceVideo';
import {
  VoiceVideoLink,
  type CallVideoChannel,
  type CallVideoPeer,
  type VoiceVideoWiring,
} from '../voice/voiceVideoLink';

export type {
  CallVideoChannel,
  CallVideoLane,
  CallVideoPeer,
} from '../voice/voiceVideoLink';

const KINDS: readonly VoiceVideoKind[] = ['camera', 'screen'];

export type CallVideoCaptures<T extends VoiceVideoTrack> = Readonly<
  Partial<Record<VoiceVideoKind, () => Promise<VoiceVideoCapture<T>>>>
>;

export type PrivateCallVideoView<T = unknown> = Readonly<{
  /** Both lanes were negotiated for sending; false hides the video controls. */
  available: boolean;
  /** Sources this device can capture at all. */
  kinds: readonly VoiceVideoKind[];
  local: VoiceVideoSlots<VoiceVideoSnapshot<T>>;
  /** Remote tracks the other person has declared on; absent means hidden. */
  remote: Readonly<Partial<Record<VoiceVideoKind, T>>>;
}>;

/** What a call screen needs: a subscribable view and one explicit action. */
export type PrivateCallVideoControls<T = unknown> = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PrivateCallVideoView<T>;
  toggle(kind: VoiceVideoKind): void;
};

/**
 * Camera and screen share for one private call: the two local sources and the
 * single link to the other person. Lanes, state messages and remote tracks are
 * the link's; see `VoiceVideoLink` for the negotiation rules.
 *
 * The platform owns the peer, the data channel events and device capture. It
 * calls `prepare`/`answering` around SDP, forwards channel and track events,
 * and calls `connected` once so availability reflects what was negotiated.
 */
export class PrivateCallVideo<T extends VoiceVideoTrack>
  implements PrivateCallVideoControls<T>, VoiceVideoWiring<T>
{
  private live = true;
  private listeners = new Set<() => void>();
  private readonly sources: VoiceVideoSlots<VoiceVideoSource<T>>;
  private readonly link: VoiceVideoLink<T>;
  private view: PrivateCallVideoView<T>;

  constructor(
    peer: CallVideoPeer<T>,
    private readonly captures: CallVideoCaptures<T>,
  ) {
    this.sources = {
      camera: this.source('camera'),
      screen: this.source('screen'),
    };
    this.link = new VoiceVideoLink<T>(
      peer,
      () => ({
        camera: this.sources.camera.snapshot.status === 'on',
        screen: this.sources.screen.snapshot.status === 'on',
      }),
      () => this.emit(),
    );
    this.view = this.build();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.view;

  private source(kind: VoiceVideoKind) {
    return new VoiceVideoSource<T>(
      (track) => this.link.publish(kind, track),
      () => {
        this.link.announce();
        this.emit();
      },
    );
  }

  prepare(offerer: boolean) {
    this.link.prepare(offerer);
  }
  answering() {
    this.link.answering();
  }
  attachChannel(channel: CallVideoChannel): boolean {
    return this.link.attachChannel(channel);
  }
  channelOpen() {
    this.link.channelOpen();
  }
  channelMessage(data: unknown) {
    this.link.channelMessage(data);
  }
  remoteTrack(mid: string | null, track: T) {
    this.link.remoteTrack(mid, track);
  }
  connected() {
    this.link.connected();
  }

  /** Starting needs a negotiated lane; stopping is always allowed (privacy). */
  toggle = (kind: VoiceVideoKind) => {
    const source = this.sources[kind];
    const capture = this.captures[kind];
    const { status } = source.snapshot;
    if (status === 'on' || status === 'starting') source.stop();
    else if (this.live && this.link.available && capture)
      void source.start(capture);
  };

  /** Stop both captures before the platform closes the peer. */
  close() {
    if (!this.live) return;
    this.live = false;
    KINDS.forEach((kind) => this.sources[kind].close());
    this.link.close();
    this.emit();
  }

  private build(): PrivateCallVideoView<T> {
    return {
      available: this.link.available,
      kinds: KINDS.filter((kind) => this.captures[kind]),
      local: {
        camera: this.sources.camera.snapshot,
        screen: this.sources.screen.snapshot,
      },
      remote: this.link.remote(),
    };
  }

  private emit() {
    this.view = this.build();
    this.listeners.forEach((listener) => listener());
  }
}
