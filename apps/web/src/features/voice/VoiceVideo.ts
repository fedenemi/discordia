import {
  VoiceVideoSource,
  VOICE_VIDEO_OFF,
  VOICE_VIDEO_STATE_CHANNEL,
  isVoiceVideoStateChannel,
  parseVoiceVideoState,
  replaceVoiceVideoTrack,
  type VoiceVideoSlots,
  type VoiceVideoState,
} from '@discordia/shared';

type VideoPeer = {
  connection: RTCPeerConnection;
  slots?: VoiceVideoSlots<RTCRtpTransceiver>;
  channel?: RTCDataChannel;
  state: VoiceVideoState;
  unusable?: boolean;
  track?: MediaStreamTrack;
  stream?: MediaStream;
  unbind?: () => void;
  publications: Promise<unknown>;
};

/** Browser video belongs to the admitted call, independently of microphone and
 * playback. Shared owns capture cancellation; this adapter owns browser tracks,
 * current-peer publication and display hints. No camera action renegotiates SDP.
 * A receiver is visible only with both an on hint and a live, unmuted camera
 * track. The hint never grants admission or proves remote hardware cleanup.
 */
export class VoiceVideo {
  private active = true;
  private peers = new Map<string, VideoPeer>();
  private localTrack?: MediaStreamTrack;
  private localStream?: MediaStream;
  private transportError?: string;
  readonly camera = new VoiceVideoSource<MediaStreamTrack>(
    (track) => this.publish(track),
    () => this.changed(),
  );

  constructor(private readonly onChange: () => void) {}

  get snapshot() {
    const camera = this.camera.snapshot;
    return {
      camera,
      cameraError:
        this.transportError ??
        (camera.error === 'publish_failed'
          ? 'No pudimos enviar tu cámara. El audio sigue conectado.'
          : camera.error
            ? 'No pudimos abrir tu cámara. Revisá el permiso y el dispositivo.'
            : undefined),
      localCamera: camera.status === 'on' ? this.localStream : undefined,
      remoteCameras: new Map(
        [...this.peers].flatMap(([id, peer]) =>
          peer.state.camera &&
          !peer.unusable &&
          peer.channel?.readyState === 'open' &&
          peer.track?.readyState === 'live' &&
          !peer.track.muted &&
          peer.stream
            ? [[id, peer.stream] as const]
            : [],
        ),
      ),
    };
  }

  /** Only the explicit camera control calls this video-only capture. A late
   * permission result is released by Shared after stop/close, never reused.
   */
  setCamera(enabled: boolean): void {
    if (!this.active) return;
    this.transportError = undefined;
    if (!enabled) {
      this.camera.stop();
      return;
    }
    if ([...this.peers.values()].some((peer) => peer.unusable)) {
      this.transportError =
        'Volvé a entrar a la llamada para recuperar el video. El audio sigue conectado.';
      this.onChange();
      return;
    }
    void this.camera.start(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: true,
      });
      return {
        getTracks: () => stream.getTracks(),
        onEnded: (listener) => {
          const track = stream.getVideoTracks()[0];
          track.addEventListener('ended', listener);
          return () => track.removeEventListener('ended', listener);
        },
        release: () => {},
      };
    });
  }

  addPeer(id: string, connection: RTCPeerConnection, offerer: boolean): void {
    const peer: VideoPeer = {
      connection,
      state: VOICE_VIDEO_OFF,
      publications: Promise.resolve(),
    };
    this.peers.set(id, peer);
    connection.ondatachannel = ({ channel }) =>
      this.acceptChannel(id, peer, channel);
    if (offerer)
      this.acceptChannel(
        id,
        peer,
        connection.createDataChannel(VOICE_VIDEO_STATE_CHANNEL, {
          ordered: true,
        }),
      );
  }

  /** ontrack may run inside setRemoteDescription before the answerer has adopted
   * the layout. Read the negotiated receiver again after SDP completes instead
   * of guessing from stream order. Its MID fixes the role for this peer lifetime.
   */
  negotiated(id: string, slots?: VoiceVideoSlots<RTCRtpTransceiver>): void {
    const peer = this.peers.get(id);
    if (!peer || !this.active) return;
    peer.slots = slots;
    const track = slots?.camera.receiver.track;
    if (track && track !== peer.track) {
      peer.unbind?.();
      peer.track = track;
      peer.stream = new MediaStream([track]);
      const changed = () => {
        if (this.current(id, peer)) this.onChange();
      };
      for (const event of ['mute', 'unmute', 'ended'])
        track.addEventListener(event, changed);
      peer.unbind = () => {
        for (const event of ['mute', 'unmute', 'ended'])
          track.removeEventListener(event, changed);
      };
    }
    this.attachCurrent(id, peer);
    this.onChange();
  }

  private current(id: string, peer: VideoPeer): boolean {
    return this.active && this.peers.get(id) === peer;
  }

  private acceptChannel(id: string, peer: VideoPeer, channel: RTCDataChannel) {
    if (
      !this.current(id, peer) ||
      peer.channel ||
      !isVoiceVideoStateChannel(channel)
    ) {
      channel.close();
      return;
    }
    peer.channel = channel;
    channel.onopen = () => {
      if (!this.current(id, peer)) return;
      this.sendState(id, peer);
      this.attachCurrent(id, peer);
    };
    channel.onmessage = ({ data }) => {
      if (!this.current(id, peer)) return;
      peer.state = parseVoiceVideoState(data) ?? VOICE_VIDEO_OFF;
      this.onChange();
    };
    channel.onclose = channel.onerror = () => this.channelLost(id, peer);
    if (channel.readyState === 'open') channel.onopen(new Event('open'));
  }

  /** Bound the reliable channel rather than queuing stale camera hints. Losing
   * it stops local capture and hides remote video, while the audio peer survives.
   */
  private sendState(id: string, peer: VideoPeer): void {
    const channel = peer.channel;
    if (
      !this.current(id, peer) ||
      peer.unusable ||
      channel?.readyState !== 'open'
    )
      return;
    if (channel.bufferedAmount > 1024) {
      this.channelLost(id, peer);
      channel.close();
      return;
    }
    try {
      channel.send(
        JSON.stringify({
          camera: this.camera.snapshot.status === 'on',
          screen: false,
        }),
      );
    } catch {
      this.channelLost(id, peer);
      channel.close();
    }
  }

  private channelLost(id: string, peer: VideoPeer): void {
    if (!this.current(id, peer) || peer.unusable) return;
    peer.state = VOICE_VIDEO_OFF;
    // Mark first: stop() broadcasts off, but must not reuse this broken channel.
    peer.unusable = true;
    this.transportError =
      'La conexión de video se perdió. El audio sigue conectado.';
    this.camera.stop();
  }

  private changed(): void {
    if (!this.active) return;
    const track = this.camera.snapshot.track;
    if (track !== this.localTrack) {
      this.localTrack = track;
      this.localStream = track ? new MediaStream([track]) : undefined;
    }
    for (const [id, peer] of this.peers) this.sendState(id, peer);
    this.onChange();
  }

  /** A new peer receives the current source only after both its lane and reliable
   * hint channel are ready. Legacy audio-only peers keep their working audio.
   */
  private attachCurrent(id: string, peer: VideoPeer): void {
    const track = this.camera.snapshot.track;
    if (!track || !this.canSend(peer)) return;
    void this.replace(id, peer, track).catch(() => {
      if (!this.current(id, peer) || this.camera.snapshot.track !== track)
        return;
      this.transportError =
        'No pudimos enviar tu cámara. El audio sigue conectado.';
      this.camera.stop();
    });
  }

  private canSend(peer: VideoPeer): boolean {
    return Boolean(
      !peer.unusable &&
      peer.slots?.camera.mid !== null &&
      peer.slots?.camera.currentDirection &&
      ['sendrecv', 'sendonly'].includes(peer.slots.camera.currentDirection) &&
      peer.channel?.readyState === 'open',
    );
  }

  /** Serialize per peer as well as per source: a newcomer attachment must not
   * finish after a later detach. Recheck ownership when queued work starts.
   */
  private replace(id: string, peer: VideoPeer, track: MediaStreamTrack | null) {
    const work = peer.publications.then(async () => {
      if (!this.current(id, peer) || !peer.slots) return;
      if (
        track &&
        (this.camera.snapshot.track !== track || !this.canSend(peer))
      )
        return;
      try {
        await replaceVoiceVideoTrack(peer.slots.camera, track);
      } catch (error) {
        if (this.current(id, peer)) throw error;
      }
    });
    peer.publications = work.catch(() => undefined);
    return work;
  }

  private async publish(track: MediaStreamTrack | null): Promise<void> {
    const peers = [...this.peers].filter(([, peer]) =>
      track ? this.canSend(peer) : Boolean(peer.slots),
    );
    const results = await Promise.allSettled(
      peers.map(([id, peer]) => this.replace(id, peer, track)),
    );
    if (!results.some((result) => result.status === 'rejected')) return;
    // Partial publication cannot leave another peer sending the rejected source.
    if (track)
      await Promise.allSettled(
        peers.map(([id, peer]) => this.replace(id, peer, null)),
      );
    throw new Error('camera_publication_failed');
  }

  removePeer(id: string): void {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    peer?.unbind?.();
    if (peer?.channel) {
      peer.channel.onopen =
        peer.channel.onmessage =
        peer.channel.onclose =
        peer.channel.onerror =
          null;
    }
    peer?.track?.stop();
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    this.camera.close();
    for (const id of this.peers.keys()) this.removePeer(id);
    this.localStream = this.localTrack = undefined;
  }
}
