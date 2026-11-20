import {
  VoiceVideoSource,
  type VoiceVideoCapture,
  type VoiceVideoKind,
  type VoiceVideoSlots,
  type VoiceVideoSnapshot,
  type VoiceVideoTrack,
} from './voiceVideo';
import {
  VoiceVideoLink,
  type CallVideoPeer,
  type VoiceVideoWiring,
} from './voiceVideoLink';

const KINDS: readonly VoiceVideoKind[] = ['camera', 'screen'];

export type VoiceRoomVideoCaptures<T extends VoiceVideoTrack> = Readonly<
  Partial<Record<VoiceVideoKind, () => Promise<VoiceVideoCapture<T>>>>
>;

export type VoiceRoomVideoView<T = unknown> = Readonly<{
  /** False once the room has ended; the controls are then hidden. */
  available: boolean;
  /** Sources this device can capture at all. */
  kinds: readonly VoiceVideoKind[];
  local: VoiceVideoSlots<VoiceVideoSnapshot<T>>;
  /** Tracks each participant has declared on, by participant id. */
  remote: ReadonlyMap<string, Readonly<Partial<Record<VoiceVideoKind, T>>>>;
}>;

/** What a room screen needs: a subscribable view and one explicit action. */
export type VoiceRoomVideoControls<T = unknown> = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): VoiceRoomVideoView<T>;
  toggle(kind: VoiceVideoKind): void;
};

/** One participant's wiring; `close` goes with the peer connection. */
export type VoiceRoomVideoPeer<T> = VoiceVideoWiring<T> & { close(): void };

/**
 * Camera and screen share for one voice room. The room is a mesh, so the two
 * local sources are captured once and the same track is sent on every
 * participant's link; each link negotiates and announces on its own, exactly
 * as a private call does.
 *
 * A source can be on with nobody connected yet: whoever connects later gets
 * the current tracks then. A participant whose link negotiated no video (an
 * older client, or a failed attach) is skipped without stopping the source,
 * because one peer's failure must not turn the camera off for the others.
 * A participant who joined without a microphone has no peer connections at
 * all, so they neither send nor receive video.
 */
export class VoiceRoomVideo<
  T extends VoiceVideoTrack,
> implements VoiceRoomVideoControls<T> {
  private live = true;
  private listeners = new Set<() => void>();
  private links = new Map<string, VoiceVideoLink<T>>();
  private readonly sources: VoiceVideoSlots<VoiceVideoSource<T>>;
  private view: VoiceRoomVideoView<T>;

  constructor(private readonly captures: VoiceRoomVideoCaptures<T>) {
    this.sources = {
      camera: this.source('camera'),
      screen: this.source('screen'),
    };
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
      (track) => this.publish(kind, track),
      () => {
        this.links.forEach((link) => link.announce());
        this.emit();
      },
    );
  }

  private async publish(kind: VoiceVideoKind, track: T | null) {
    await Promise.all(
      [...this.links.values()].map((link) => this.attach(link, kind, track)),
    );
  }

  /** Never rejects: a peer that cannot take the track just shows no video. */
  private async attach(
    link: VoiceVideoLink<T>,
    kind: VoiceVideoKind,
    track: T | null,
  ) {
    if (track && !link.available) return;
    await link.publish(kind, track).catch(() => undefined);
  }

  /** Register a participant's peer connection as soon as the platform creates it. */
  addPeer(
    participantId: string,
    peer: CallVideoPeer<T>,
  ): VoiceRoomVideoPeer<T> {
    const link = new VoiceVideoLink<T>(
      peer,
      () => ({
        camera: this.sources.camera.snapshot.status === 'on',
        screen: this.sources.screen.snapshot.status === 'on',
      }),
      () => this.emit(),
    );
    if (this.live) this.links.set(participantId, link);
    return {
      prepare: (offerer) => link.prepare(offerer),
      answering: () => link.answering(),
      attachChannel: (channel) => link.attachChannel(channel),
      channelOpen: () => link.channelOpen(),
      channelMessage: (data) => link.channelMessage(data),
      remoteTrack: (mid, track) => link.remoteTrack(mid, track),
      connected: () => {
        link.connected();
        // A source captured before this peer connected is sent to it now. The
        // track exists from capture on, so a start still in flight is covered.
        for (const kind of KINDS) {
          const { track } = this.sources[kind].snapshot;
          if (track) void this.attach(link, kind, track);
        }
      },
      close: () => {
        link.close();
        if (this.links.get(participantId) === link)
          this.links.delete(participantId);
        this.emit();
      },
    };
  }

  /** Stopping is always allowed (privacy); starting needs a live room. */
  toggle = (kind: VoiceVideoKind) => {
    const source = this.sources[kind];
    const capture = this.captures[kind];
    const { status } = source.snapshot;
    if (status === 'on' || status === 'starting') source.stop();
    else if (this.live && capture) void source.start(capture);
  };

  /** Stop both captures before the platform closes the peers. */
  close() {
    if (!this.live) return;
    this.live = false;
    KINDS.forEach((kind) => this.sources[kind].close());
    this.links.forEach((link) => link.close());
    this.links.clear();
    this.emit();
  }

  private build(): VoiceRoomVideoView<T> {
    const remote = new Map<string, Partial<Record<VoiceVideoKind, T>>>();
    for (const [id, link] of this.links) {
      const tracks = link.remote();
      if (tracks.camera || tracks.screen) remote.set(id, tracks);
    }
    return {
      available: this.live,
      kinds: KINDS.filter((kind) => this.captures[kind]),
      local: {
        camera: this.sources.camera.snapshot,
        screen: this.sources.screen.snapshot,
      },
      remote,
    };
  }

  private emit() {
    this.view = this.build();
    this.listeners.forEach((listener) => listener());
  }
}
