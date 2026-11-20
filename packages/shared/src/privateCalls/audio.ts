import type { VoiceSignal } from '../voice/voiceProtocol';
import type { PrivateCallVideoControls } from './video';

type Description = { type: 'offer' | 'answer'; sdp: string };
type Ice = {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
};
/** Only the WebRTC operations shared by browser and native implementations.
 * Platform adapters own permissions, capture, playback and track release.
 */
export type CallAudioDevice = {
  peer: {
    readonly remoteDescription: unknown;
    readonly signalingState: string;
    createOffer(): Promise<{ sdp?: string }>;
    createAnswer(): Promise<{ sdp?: string }>;
    setLocalDescription(value: Description): Promise<void>;
    setRemoteDescription(value: Description): Promise<void>;
    addIceCandidate(value: Ice): Promise<void>;
  };
  /** Prepare negotiated video lanes before either side applies SDP; capture stays explicit. */
  prepare?(offerer: boolean): void;
  /** The answerer adopts the offer's video lanes here: after the remote offer
   * is applied and before the answer is created, the only moment they exist
   * and can still be made two-way without a later renegotiation.
   */
  answering?(): void;
  /** Camera and screen share for this peer, when the platform supports it. */
  video?: PrivateCallVideoControls;
  mute(value: boolean): void;
  close(): void;
};
export type CallAudioFactory = (events: {
  signal: AbortSignal;
  ice(signal: VoiceSignal): void;
  connected(): void;
  failed(): void;
}) => Promise<CallAudioDevice>;

/** One consented call owns one capture and peer. Serializing SDP/ICE lets an
 * offer wait for permission without losing early candidates. Teardown fences
 * every await and releases a late capture instead of resurrecting the call.
 * The caller offers once; reconnect never reuses this owner or negotiation.
 */
export class PrivateCallAudio {
  private live = true;
  private device?: CallAudioDevice;
  private events: Promise<void> = Promise.resolve();
  private ice: Ice[] = [];
  private seen = new Set<string>();
  private muted = false;
  private offerer = false;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout>;
  constructor(
    private factory: CallAudioFactory,
    private send: (signal: VoiceSignal) => void,
    private changed: (
      status: 'microphone' | 'connecting' | 'connected',
    ) => void,
    private failed: () => void,
  ) {
    this.timer = setTimeout(() => this.fail(), 30_000);
  }
  start(offerer: boolean) {
    this.offerer = offerer;
    this.events = this.open(offerer).catch(() => this.fail());
  }
  private async open(offerer: boolean) {
    this.changed('microphone');
    const device = await this.factory({
      signal: this.controller.signal,
      ice: (signal) => {
        if (this.live) this.send(signal);
      },
      connected: () => {
        if (!this.live) return;
        clearTimeout(this.timer);
        this.changed('connected');
      },
      failed: () => this.fail(),
    });
    if (!this.live) {
      device.close();
      return;
    }
    this.device = device;
    device.mute(this.muted);
    device.prepare?.(offerer);
    this.changed('connecting');
    if (offerer) {
      const offer = await device.peer.createOffer();
      if (this.live) await this.local('offer', offer.sdp);
    }
  }
  receive(signal: VoiceSignal) {
    if (!this.live) return;
    const key = JSON.stringify(signal);
    if (this.seen.has(key)) return;
    if (this.seen.size >= 256) {
      this.fail();
      return;
    }
    this.seen.add(key);
    this.events = this.events
      .then(() => this.apply(signal))
      .catch(() => this.fail());
  }
  /** Empty ICE markers need no native operation. Other candidates wait for a
   * remote description; a duplicate SDP must not restart a stable connection.
   */
  private async apply(signal: VoiceSignal) {
    if (!this.live || !this.device) return;
    const peer = this.device.peer;
    if (signal.type === 'ice') {
      if (!signal.candidate) return;
      const ice = {
        candidate: signal.candidate,
        sdpMid: signal.sdp_mid ?? null,
        sdpMLineIndex: signal.sdp_mline_index ?? null,
      };
      if (peer.remoteDescription) await peer.addIceCandidate(ice);
      else this.ice.push(ice);
      return;
    }
    if (signal.type === 'answer' && peer.signalingState !== 'have-local-offer')
      return;
    if (signal.type === 'answer' && !this.offerer) return;
    if (signal.type === 'offer' && this.offerer) return;
    if (signal.type === 'offer' && peer.signalingState !== 'stable') return;
    await peer.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    for (const ice of this.ice.splice(0)) {
      if (!this.live) return;
      await peer.addIceCandidate(ice);
    }
    if (!this.live || signal.type !== 'offer') return;
    this.device.answering?.();
    const answer = await peer.createAnswer();
    if (this.live) await this.local('answer', answer.sdp);
  }
  private async local(type: 'offer' | 'answer', sdp?: string) {
    if (!sdp || !this.live || !this.device)
      throw new Error('Negotiation unavailable');
    await this.device.peer.setLocalDescription({ type, sdp });
    if (this.live) this.send({ type, sdp });
  }
  /** Present once the device exists; it retires with this call's peer. */
  get video(): PrivateCallVideoControls | undefined {
    return this.device?.video;
  }
  mute(value: boolean) {
    this.muted = value;
    this.device?.mute(value);
  }
  private fail() {
    if (!this.live) return;
    this.close();
    this.failed();
  }
  close() {
    if (!this.live) return;
    this.live = false;
    this.controller.abort();
    clearTimeout(this.timer);
    this.device?.close();
    this.device = undefined;
    this.ice = [];
    this.seen.clear();
  }
}
