import {
  VOICE_VIDEO_OFF,
  isVoiceVideoStateChannel,
  negotiatedVoiceVideoSlots,
  parseVoiceVideoState,
  prepareVoiceVideoAnswer,
  replaceVoiceVideoTrack,
  reserveVoiceVideoSlots,
  voiceVideoKindForMid,
  type VoiceVideoKind,
  type VoiceVideoSlot,
  type VoiceVideoSlots,
  type VoiceVideoState,
  type VoiceVideoTrack,
} from './voiceVideo';

const KINDS: readonly VoiceVideoKind[] = ['camera', 'screen'];
const SENDING = ['sendrecv', 'sendonly'];

/** A negotiated video transceiver, as browser and native WebRTC both expose it. */
export type CallVideoLane<T> = VoiceVideoSlot<T> & { direction: string };

export type CallVideoPeer<T> = {
  addTransceiver(
    kind: 'video',
    init: { direction: 'sendrecv' },
  ): CallVideoLane<T>;
  getTransceivers(): readonly CallVideoLane<T>[];
};

/** The reliable data channel that carries each side's camera/screen state. */
export type CallVideoChannel = {
  readonly label: string;
  readonly ordered: boolean;
  readonly maxRetransmits?: number | null;
  readonly maxPacketLifeTime?: number | null;
  readonly readyState: string;
  send(data: string): void;
};

/**
 * What a platform forwards for one peer connection: SDP moments, data-channel
 * events and incoming tracks. A private call has one of these; a voice room
 * has one per participant.
 */
export type VoiceVideoWiring<T> = {
  /** Before the offer is created. Only the offerer reserves lanes. */
  prepare(offerer: boolean): void;
  /** After the remote offer is applied and before the answer is created. */
  answering(): void;
  /** False rejects the channel; the caller closes it. */
  attachChannel(channel: CallVideoChannel): boolean;
  channelOpen(): void;
  channelMessage(data: unknown): void;
  remoteTrack(mid: string | null, track: T): void;
  /** Once, when the peer connection reports connected. */
  connected(): void;
};

/**
 * Video for one peer connection. Audio negotiation is untouched: the offerer
 * reserves two video lanes after the microphone and the answerer adopts them,
 * so turning video on later only replaces a track and never renegotiates. A
 * remote track is shown only while the other side's state message says that
 * source is on, because an empty reserved receiver looks the same as a live
 * one. A peer that answered without video (an older client) simply stays
 * unavailable instead of failing the connection.
 *
 * The link does not own capture: its owner passes the local state to announce
 * and the tracks to publish, which is what lets a voice room send one camera
 * to every participant.
 */
export class VoiceVideoLink<
  T extends VoiceVideoTrack,
> implements VoiceVideoWiring<T> {
  private live = true;
  private negotiated = false;
  private slots?: VoiceVideoSlots<CallVideoLane<T>>;
  private channel?: CallVideoChannel;
  private sent = '';
  private remoteState: VoiceVideoState = VOICE_VIDEO_OFF;
  private received = new Map<string, T>();

  constructor(
    private readonly peer: CallVideoPeer<T>,
    private readonly localState: () => VoiceVideoState,
    private readonly onChange: () => void,
  ) {}

  /** Both lanes were negotiated for sending. */
  get available(): boolean {
    return this.negotiated;
  }

  prepare(offerer: boolean): void {
    if (offerer && this.live) this.slots = reserveVoiceVideoSlots(this.peer);
  }

  answering(): void {
    if (this.live) this.slots = prepareVoiceVideoAnswer(this.peer);
  }

  /** Keep the first valid state channel; the caller closes a rejected one. */
  attachChannel(channel: CallVideoChannel): boolean {
    if (!this.live || this.channel || !isVoiceVideoStateChannel(channel))
      return false;
    this.channel = channel;
    this.sent = '';
    this.announce();
    return true;
  }

  channelOpen(): void {
    this.sent = '';
    this.announce();
  }

  /** Invalid state hides remote video rather than trusting a stale value. */
  channelMessage(data: unknown): void {
    if (!this.live) return;
    this.remoteState = parseVoiceVideoState(data) ?? VOICE_VIDEO_OFF;
    this.onChange();
  }

  /** Tracks may arrive before the lanes are adopted, so keep them by MID. */
  remoteTrack(mid: string | null, track: T): void {
    if (!this.live || !mid || track.kind !== 'video') return;
    this.received.set(mid, track);
    this.onChange();
  }

  connected(): void {
    if (!this.live) return;
    const negotiated = this.slots && negotiatedVoiceVideoSlots(this.peer);
    this.negotiated = Boolean(
      negotiated &&
      KINDS.every((kind) =>
        SENDING.includes(this.slots![kind].currentDirection ?? ''),
      ),
    );
    this.onChange();
  }

  /** Send absolute state, once per change, only on an open channel. */
  announce(): void {
    const channel = this.channel;
    if (!this.live || channel?.readyState !== 'open') return;
    const state = JSON.stringify(this.localState());
    if (state === this.sent) return;
    try {
      channel.send(state);
      this.sent = state;
    } catch {
      // A closing channel drops the message; the peer is about to go away.
    }
  }

  /** Detaching with no lane is a no-op: hang-up must not report a failure. */
  async publish(kind: VoiceVideoKind, track: T | null): Promise<void> {
    if (!this.slots) {
      if (track) throw new Error('video_not_negotiated');
      return;
    }
    await replaceVoiceVideoTrack(this.slots[kind], track);
  }

  /** Remote tracks the other side has declared on; absent means hidden. */
  remote(): Readonly<Partial<Record<VoiceVideoKind, T>>> {
    const remote: Partial<Record<VoiceVideoKind, T>> = {};
    if (!this.slots) return remote;
    for (const [mid, track] of this.received) {
      const kind = voiceVideoKindForMid(this.slots, mid);
      if (kind && this.remoteState[kind]) remote[kind] = track;
    }
    return remote;
  }

  /** Forget the peer's state. The owner stops capture; the platform closes the peer. */
  close(): void {
    this.live = false;
    this.negotiated = false;
    this.remoteState = VOICE_VIDEO_OFF;
    this.received.clear();
    this.channel = undefined;
  }
}
