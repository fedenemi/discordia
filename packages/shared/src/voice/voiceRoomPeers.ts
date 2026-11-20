import type { CallAudioDevice } from '../privateCalls/audio';
import type { VoiceSignal } from './voiceProtocol';
import type { VoiceRoomVideoControls } from './voiceRoomVideo';

/** One peer connection to another participant, created by the platform. */
export type VoicePeerDevice = Readonly<{
  peer: CallAudioDevice['peer'];
  /** Reserve video lanes before this side's offer is created. */
  prepare?(offerer: boolean): void;
  /** Adopt the offer's video lanes before the answer is created. */
  answering?(): void;
  close(): void;
}>;

/**
 * The platform's media for one room: the captured microphone and a factory for
 * peer connections that already carry it. Playback of remote audio is also the
 * platform's, which is why deafening is asked of it.
 */
export type VoiceRoomMedia = Readonly<{
  tracks(): readonly { enabled: boolean; readyState: string }[];
  createPeer(
    participantId: string,
    events: Readonly<{ ice(signal: VoiceSignal): void; failed(): void }>,
  ): VoicePeerDevice;
  setDeafened(deafened: boolean): void;
  /** Camera and screen share for the room, when the platform supports it. */
  video?: VoiceRoomVideoControls;
  close(): void;
}>;

type Ice = Extract<VoiceSignal, { type: 'ice' }>;

type Link = {
  device: VoicePeerDevice;
  /** Serialises negotiation steps for this peer. */
  queue: Promise<void>;
  /** Candidates that arrived before the remote description. */
  pending: Ice[];
  closed: boolean;
};

type Transport = Readonly<{
  send(target: string, signal: VoiceSignal): void;
}>;

/**
 * The room's peer mesh. Each pair of participants has one connection, and to
 * avoid both sides offering at once the participant with the smaller id is the
 * one that offers. Steps for one peer run in order; candidates wait for the
 * remote description; signals may be duplicated by the transport, so each
 * request id is applied once. Without media (a listener that could not capture)
 * no connection is created, and the user simply appears in the roster.
 */
export class VoiceRoomPeers {
  private links = new Map<string, Link>();
  private seen = new Set<string>();

  constructor(
    private readonly ownId: string,
    private readonly media: VoiceRoomMedia | undefined,
    private readonly transport: Transport,
  ) {}

  /** Match connections to the current roster. */
  reconcile(participantIds: readonly string[]): void {
    const present = new Set(participantIds);
    for (const [id, link] of this.links) {
      if (!present.has(id)) this.drop(id, link);
    }
    for (const id of participantIds) {
      if (id === this.ownId || this.links.has(id)) continue;
      const link = this.open(id);
      if (link && this.ownId < id)
        this.run(id, link, () => this.offer(id, link));
    }
  }

  /** Apply a signal from another participant. */
  receive(from: string, requestId: string, signal: VoiceSignal): void {
    if (this.seen.has(requestId)) return;
    this.seen.add(requestId);
    if (this.seen.size > 512)
      this.seen.delete(this.seen.values().next().value!);
    // An offer can arrive before the roster that names its sender.
    const link = this.links.get(from) ?? this.open(from);
    if (!link) return;
    this.run(from, link, () => this.apply(from, link, signal));
  }

  close(): void {
    for (const [id, link] of this.links) this.drop(id, link);
    this.seen.clear();
  }

  private open(id: string): Link | undefined {
    if (!this.media) return undefined;
    let link: Link | undefined = undefined;
    const device = this.media.createPeer(id, {
      ice: (signal) => this.transport.send(id, signal),
      failed: () => {
        // Drop the connection; the next roster rebuilds it if both remain.
        if (link && this.links.get(id) === link) this.drop(id, link);
      },
    });
    link = { device, queue: Promise.resolve(), pending: [], closed: false };
    this.links.set(id, link);
    return link;
  }

  private drop(id: string, link: Link): void {
    link.closed = true;
    this.links.delete(id);
    link.device.close();
  }

  private run(id: string, link: Link, step: () => Promise<void>): void {
    link.queue = link.queue
      .then(() => (link.closed ? undefined : step()))
      .catch(() => {
        // A failed negotiation ends this connection, not the room.
        if (this.links.get(id) === link) this.drop(id, link);
      });
  }

  private async offer(id: string, link: Link): Promise<void> {
    const { peer } = link.device;
    link.device.prepare?.(true);
    const offer = await peer.createOffer();
    if (!offer.sdp) throw new Error('Empty offer');
    await peer.setLocalDescription({ type: 'offer', sdp: offer.sdp });
    this.transport.send(id, { type: 'offer', sdp: offer.sdp });
  }

  private async apply(
    id: string,
    link: Link,
    signal: VoiceSignal,
  ): Promise<void> {
    const { peer } = link.device;
    if (signal.type === 'ice') {
      if (peer.remoteDescription)
        await peer.addIceCandidate(toCandidate(signal));
      else link.pending.push(signal);
      return;
    }
    await peer.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    if (signal.type === 'offer') {
      link.device.answering?.();
      const answer = await peer.createAnswer();
      if (!answer.sdp) throw new Error('Empty answer');
      await peer.setLocalDescription({ type: 'answer', sdp: answer.sdp });
      this.transport.send(id, { type: 'answer', sdp: answer.sdp });
    }
    for (const candidate of link.pending.splice(0)) {
      await peer.addIceCandidate(toCandidate(candidate));
    }
  }
}

function toCandidate(signal: Ice) {
  return {
    candidate: signal.candidate,
    sdpMid: signal.sdp_mid ?? null,
    sdpMLineIndex: signal.sdp_mline_index ?? null,
  };
}
