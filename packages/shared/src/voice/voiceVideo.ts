/** Camera and screen share capture rules, while platforms retain device APIs.
 * Each call owns two independent sources. The offerer reserves video
 * transceivers after audio, in camera/screen order; the answerer adopts them.
 * Slots carry no capture by
 * themselves and do not change admission, microphone permissions or signaling.
 */
export type VoiceVideoKind = 'camera' | 'screen';
export type VoiceVideoSlots<T> = Readonly<Record<VoiceVideoKind, T>>;

export const VOICE_VIDEO_STATE_CHANNEL = 'discordia.video-state.v1';
export const VOICE_VIDEO_OFF = Object.freeze({ camera: false, screen: false });
export type VoiceVideoState = Readonly<{ camera: boolean; screen: boolean }>;

/** Browser uses null; Android's bridge uses -1 for unlimited retransmission.
 * Native declarations also allow undefined. A zero retry/lifetime limit is
 * unreliable and must be rejected. Android fills incoming metadata with defaults,
 * so these reported values cannot prove a remote client's actual configuration.
 */
export function isVoiceVideoStateChannel(channel: {
  readonly label: string;
  readonly ordered: boolean;
  readonly maxRetransmits?: number | null;
  readonly maxPacketLifeTime?: number | null;
}): boolean {
  return (
    channel.label === VOICE_VIDEO_STATE_CHANNEL &&
    channel.ordered &&
    [null, undefined, -1].includes(channel.maxRetransmits) &&
    [null, undefined, -1].includes(channel.maxPacketLifeTime)
  );
}

/** An ordered, reliable peer channel carries absolute display state. Empty
 * reserved receivers and RTP mute alone do not prove camera-on/off. Identity
 * comes from the admitted peer, never this untrusted payload. Invalid state is
 * unusable; receivers hide video while preserving audio. No audio is sent here.
 */
export function parseVoiceVideoState(
  raw: unknown,
): VoiceVideoState | undefined {
  if (typeof raw !== 'string' || raw.length > 64) return;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const state = value as Record<string, unknown>;
    if (
      Object.keys(state).length !== 2 ||
      typeof state.camera !== 'boolean' ||
      typeof state.screen !== 'boolean'
    )
      return;
    return { camera: state.camera, screen: state.screen };
  } catch {
    return;
  }
}

/** Only the offerer reserves both lanes before the first offer. Replacing a track later
 * needs no new offer when it fits the negotiated codec envelope. Never remove
 * or stop a transceiver on camera-off: its MID identifies that source for the
 * whole peer lifetime. Audio must already occupy the first transceiver.
 */
export function reserveVoiceVideoSlots<T>(peer: {
  addTransceiver(kind: 'video', init: { direction: 'sendrecv' }): T;
}): VoiceVideoSlots<T> {
  return {
    camera: peer.addTransceiver('video', { direction: 'sendrecv' }),
    screen: peer.addTransceiver('video', { direction: 'sendrecv' }),
  };
}

/** Read the initial negotiated audio/camera/screen layout on either platform.
 * The answerer must adopt the offer's transceivers instead of pre-creating video
 * slots that may remain unassociated. Ignore unassociated local transceivers;
 * an audio-only or different layout has no agreed video roles. No later SDP
 * renegotiation or transceiver reordering is supported by this contract.
 */
export function negotiatedVoiceVideoSlots<
  T extends {
    readonly mid: string | null;
    readonly receiver: { readonly track: { readonly kind: string } | null };
  },
>(peer: { getTransceivers(): readonly T[] }): VoiceVideoSlots<T> | undefined {
  const lanes = peer.getTransceivers().filter((lane) => lane.mid !== null);
  if (
    lanes.length !== 3 ||
    lanes[0].receiver.track?.kind !== 'audio' ||
    lanes[1].receiver.track?.kind !== 'video' ||
    lanes[2].receiver.track?.kind !== 'video' ||
    new Set(lanes.map((lane) => lane.mid)).size !== 3
  )
    return;
  return { camera: lanes[1], screen: lanes[2] };
}

/** Adopt incoming lanes before createAnswer and allow either person to send
 * later. WebRTC may create the answerer's receivers as recvonly; leaving that
 * default would require a new offer when its user enables camera or screen.
 * The direction reserves capability only and never requests device capture.
 */
export function prepareVoiceVideoAnswer<
  T extends {
    readonly mid: string | null;
    readonly receiver: { readonly track: { readonly kind: string } | null };
    direction: string;
  },
>(peer: { getTransceivers(): readonly T[] }): VoiceVideoSlots<T> | undefined {
  const slots = negotiatedVoiceVideoSlots(peer);
  if (!slots) return;
  slots.camera.direction = slots.screen.direction = 'sendrecv';
  return slots;
}

/** Resolve the negotiated MID, never a user ID, track label or stream order.
 * The owning peer supplies the participant identity. Unnegotiated, unknown or
 * ambiguous MIDs have no video role and must not replace a received audio stream.
 */
export function voiceVideoKindForMid(
  slots: VoiceVideoSlots<{ readonly mid: string | null }>,
  mid: string | null,
): VoiceVideoKind | undefined {
  if (!mid || slots.camera.mid === slots.screen.mid) return;
  if (slots.camera.mid === mid) return 'camera';
  if (slots.screen.mid === mid) return 'screen';
}

export type VoiceVideoTrack = {
  readonly kind: string;
  readonly readyState: string;
  stop(): void;
};

export type VoiceVideoSlot<T> = Readonly<{
  mid: string | null;
  currentDirection: string | null;
  receiver: { readonly track: { readonly kind: string } | null };
  sender: {
    readonly track: T | null;
    replaceTrack(track: T | null): Promise<void>;
  };
}>;

/** Reuse an established lane without renegotiation or microphone replacement.
 * A legacy audio-only answer leaves video unnegotiated; report that locally.
 * Native 124.0.8 can resolve replaceTrack after failure, so verify sender.track
 * too. A caller must stop a rejected capture; it must never restart the call or
 * silently renegotiate to recover video. Null detaches video without capture.
 */
export async function replaceVoiceVideoTrack<T extends VoiceVideoTrack>(
  slot: VoiceVideoSlot<T>,
  track: T | null,
): Promise<void> {
  if (slot.receiver.track?.kind !== 'video')
    throw new Error('video_wrong_slot');
  if (
    track &&
    (track.kind !== 'video' ||
      track.readyState !== 'live' ||
      slot.mid === null ||
      !['sendrecv', 'sendonly'].includes(slot.currentDirection ?? ''))
  )
    throw new Error('video_not_negotiated');
  await slot.sender.replaceTrack(track);
  if (slot.sender.track !== track) throw new Error('video_replacement_failed');
}

/** One video-only capture. Shared stops its tracks; release then frees the
 * platform container (for example native MediaStream.release). Capture adapters
 * must request video only and retain all returned tracks for validation/cleanup.
 * onEnded subscribes to the video track and returns its unsubscribe callback;
 * this keeps native event-type workarounds outside the shared track contract.
 */
export type VoiceVideoCapture<T extends VoiceVideoTrack> = Readonly<{
  getTracks(): readonly T[];
  onEnded(listener: () => void): () => void;
  release(): void;
}>;

export type VoiceVideoSnapshot<T> = Readonly<{
  status: 'off' | 'starting' | 'on' | 'error';
  pending: boolean;
  track?: T;
  error?: 'capture_failed' | 'invalid_capture' | 'publish_failed';
}>;

/** Own one camera OR screen source for one admitted call. The platform's
 * publish callback replaces only that lane on its current peers; new peers
 * attach snapshot.track after negotiation. One capture dialog may be pending.
 * Stopping releases capture immediately, even if a replacement is still pending.
 * Publication is serialized so a late detach cannot clear a newer track.
 * Closing is terminal: stale capture results are released, never reused by the
 * next call. Device permissions and peer teardown remain platform responsibilities.
 */
export class VoiceVideoSource<T extends VoiceVideoTrack> {
  private active = true;
  private revision = 0;
  private pending = false;
  private capture?: VoiceVideoCapture<T>;
  private track?: T;
  private removeEnded?: () => void;
  private status: VoiceVideoSnapshot<T>['status'] = 'off';
  private error?: VoiceVideoSnapshot<T>['error'];
  private publications: Promise<unknown> = Promise.resolve();
  private readonly ended = () => this.stop();

  constructor(
    private readonly publish: (track: T | null) => Promise<void>,
    private readonly onChange: () => void,
  ) {}

  get snapshot(): VoiceVideoSnapshot<T> {
    return {
      status: this.status,
      pending: this.pending,
      track: this.track,
      error: this.error,
    };
  }

  /** Only an explicit action may call capture. Cancellation cannot dismiss an
   * OS dialog, but its eventual result is fenced and released. A failed camera
   * or screen publication stops that source, leaving audio and the other source
   * with their existing owners. Returning false never grants transmission.
   */
  async start(capture: () => Promise<VoiceVideoCapture<T>>): Promise<boolean> {
    if (!this.active || this.pending || this.capture) return false;
    const revision = ++this.revision;
    this.pending = true;
    this.update('starting');
    let error: VoiceVideoSnapshot<T>['error'] = 'capture_failed';
    try {
      const acquired = await capture();
      error = 'invalid_capture';
      if (!this.acceptCapture(acquired, revision)) return false;
      error = 'publish_failed';
      if (!(await this.enqueue(this.track!, revision))) return false;
      this.update('on');
      return true;
    } catch {
      if (this.active && revision === this.revision) {
        this.clearCapture();
        this.update('error', error);
      }
      return false;
    } finally {
      this.pending = false;
      if (this.active) this.onChange();
    }
  }

  /** Local privacy does not wait for a peer or a successful native detach. */
  stop(): void {
    const revision = ++this.revision;
    this.clearCapture();
    this.update('off');
    void this.enqueue(null, revision).catch(() => {
      if (this.active && revision === this.revision)
        this.update('error', 'publish_failed');
    });
  }

  /** Retire this call's source permanently; late capture cannot notify a new call. */
  close(): void {
    if (!this.active) return;
    this.active = false;
    this.stop();
  }

  /** Validate the whole capture before publishing; invalid or retired results
   * still belong to this operation and must release every acquired track.
   */
  private acceptCapture(
    capture: VoiceVideoCapture<T>,
    revision: number,
  ): boolean {
    const tracks = capture.getTracks();
    if (!this.active || revision !== this.revision) {
      this.release(capture);
      return false;
    }
    if (
      tracks.length !== 1 ||
      tracks[0].kind !== 'video' ||
      tracks[0].readyState !== 'live'
    ) {
      this.release(capture);
      throw new Error('invalid_capture');
    }
    this.capture = capture;
    this.track = tracks[0];
    this.removeEnded = capture.onEnded(this.ended);
    return true;
  }

  /** Serialize native replacements, skipping retired commands before they start.
   * A running native operation cannot be cancelled; its track is stopped on
   * departure and its completion cannot mark the retired source as on.
   */
  private enqueue(track: T | null, revision: number): Promise<boolean> {
    const work = this.publications.then(async () => {
      if (revision !== this.revision || (track && !this.active)) return false;
      await this.publish(track);
      return revision === this.revision && (!track || this.active);
    });
    // Recover only the queue tail. The operation's caller still handles failure.
    this.publications = work.catch(() => undefined);
    return work;
  }

  private clearCapture(): void {
    const capture = this.capture;
    this.removeEnded?.();
    this.removeEnded = undefined;
    this.capture = this.track = undefined;
    if (capture) this.release(capture);
  }

  private release(capture: VoiceVideoCapture<T>): void {
    try {
      for (const track of capture.getTracks()) track.stop();
    } finally {
      capture.release();
    }
  }

  private update(
    status: VoiceVideoSnapshot<T>['status'],
    error?: VoiceVideoSnapshot<T>['error'],
  ): void {
    this.status = status;
    this.error = error;
    this.onChange();
  }
}
