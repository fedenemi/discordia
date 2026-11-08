import {
  VoiceVideoSource,
  VOICE_VIDEO_OFF,
  VOICE_VIDEO_STATE_CHANNEL,
  isVoiceVideoStateChannel,
  parseVoiceVideoState,
  replaceVoiceVideoTrack,
  type VoiceVideoKind,
  type VoiceVideoSlots,
  type VoiceVideoState,
} from '@discordia/shared';

type ReceivedVideo = {
  track?: MediaStreamTrack;
  stream?: MediaStream;
  unbind?: () => void;
};

type VideoPeer = {
  connection: RTCPeerConnection;
  slots?: VoiceVideoSlots<RTCRtpTransceiver>;
  channel?: RTCDataChannel;
  state: VoiceVideoState;
  unusable?: boolean;
  received: Record<VoiceVideoKind, ReceivedVideo>;
  publications: Promise<unknown>;
};

/** Browser video belongs to the admitted call, independently of microphone and
 * playback. Shared owns capture cancellation; this adapter owns browser tracks,
 * current-peer publication and display hints. Neither source renegotiates SDP.
 * A receiver is visible only with both an on hint and a live, unmuted source
 * track. The hint never grants admission or proves remote hardware cleanup.
 */
export class VoiceVideo {
  private active = true;
  private peers = new Map<string, VideoPeer>();
  private localStreams: Partial<Record<VoiceVideoKind, MediaStream>> = {};
  private transportError?: string;
  private publicationErrors: Partial<Record<VoiceVideoKind, string>> = {};
  readonly camera = new VoiceVideoSource<MediaStreamTrack>(
    (track) => this.publish('camera', track),
    () => this.changed(),
  );

  readonly screen = new VoiceVideoSource<MediaStreamTrack>(
    (track) => this.publish('screen', track),
    () => this.changed(),
  );

  constructor(private readonly onChange: () => void) {}

  get snapshot() {
    return {
      camera: this.camera.snapshot,
      screen: this.screen.snapshot,
      cameraError: this.sourceError('camera'),
      screenError: this.sourceError('screen'),
      localCamera:
        this.camera.snapshot.status === 'on'
          ? this.localStreams.camera
          : undefined,
      localScreen:
        this.screen.snapshot.status === 'on'
          ? this.localStreams.screen
          : undefined,
      remoteCameras: this.remoteStreams('camera'),
      remoteScreens: this.remoteStreams('screen'),
    };
  }

  private sourceError(kind: VoiceVideoKind): string | undefined {
    if (this.transportError) return this.transportError;
    if (this.publicationErrors[kind]) return this.publicationErrors[kind];
    const error = this[kind].snapshot.error;
    if (!error) return;
    if (kind === 'screen')
      return error === 'publish_failed'
        ? 'No pudimos enviar tu pantalla. La cámara y el audio siguen conectados.'
        : 'No se inició la pantalla compartida. El selector se canceló o el navegador no permitió la captura. Podés intentar de nuevo.';
    return error === 'publish_failed'
      ? 'No pudimos enviar tu cámara. El audio sigue conectado.'
      : 'No pudimos abrir tu cámara. Revisá el permiso y el dispositivo.';
  }

  private remoteStreams(kind: VoiceVideoKind): Map<string, MediaStream> {
    return new Map(
      [...this.peers].flatMap(([id, peer]) => {
        const { track, stream } = peer.received[kind];
        return peer.state[kind] &&
          !peer.unusable &&
          peer.channel?.readyState === 'open' &&
          track?.readyState === 'live' &&
          !track.muted &&
          stream
          ? [[id, stream] as const]
          : [];
      }),
    );
  }

  setCamera(enabled: boolean): void {
    this.setSource('camera', enabled);
  }

  setScreen(enabled: boolean): void {
    this.setSource('screen', enabled);
  }

  /** Capture is requested inside the explicit click, before any asynchronous
   * work can lose browser user activation. Screen requests no system audio.
   * Each source has its own pending dialog and late-result cleanup; stopping or
   * cancelling screen capture must never stop the camera or microphone.
   */
  private setSource(kind: VoiceVideoKind, enabled: boolean): void {
    if (!this.active) return;
    this.transportError = undefined;
    delete this.publicationErrors[kind];
    if (!enabled) {
      this[kind].stop();
      return;
    }
    if ([...this.peers.values()].some((peer) => peer.unusable)) {
      this.transportError =
        'Volvé a entrar a la llamada para recuperar el video. El audio sigue conectado.';
      this.onChange();
      return;
    }
    void this[kind].start(async () => {
      const constraints = { audio: false, video: true };
      const stream = await (kind === 'screen'
        ? navigator.mediaDevices.getDisplayMedia(constraints)
        : navigator.mediaDevices.getUserMedia(constraints));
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
      received: { camera: {}, screen: {} },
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
    for (const kind of ['camera', 'screen'] as const) {
      const received = peer.received[kind];
      const track = slots?.[kind].receiver.track;
      if (!track || track === received.track) continue;
      received.unbind?.();
      received.track = track;
      received.stream = new MediaStream([track]);
      const changed = () => {
        if (this.current(id, peer)) this.onChange();
      };
      for (const event of ['mute', 'unmute', 'ended'])
        track.addEventListener(event, changed);
      received.unbind = () => {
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
          screen: this.screen.snapshot.status === 'on',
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
    this.screen.stop();
  }

  private changed(): void {
    if (!this.active) return;
    for (const kind of ['camera', 'screen'] as const) {
      const track = this[kind].snapshot.track;
      if (track !== this.localStreams[kind]?.getVideoTracks()[0])
        this.localStreams[kind] = track ? new MediaStream([track]) : undefined;
    }
    for (const [id, peer] of this.peers) this.sendState(id, peer);
    this.onChange();
  }

  /** A new peer receives the current source only after both its lane and reliable
   * hint channel are ready. Legacy audio-only peers keep their working audio.
   */
  private attachCurrent(id: string, peer: VideoPeer): void {
    for (const kind of ['camera', 'screen'] as const) {
      const track = this[kind].snapshot.track;
      if (!track || !this.canSend(peer, kind)) continue;
      void this.replace(id, peer, kind, track).catch(() => {
        if (!this.current(id, peer) || this[kind].snapshot.track !== track)
          return;
        // Stop only this source. The other source and audio retain ownership.
        this[kind].stop();
        this.publicationErrors[kind] =
          'No pudimos enviar este video al nuevo participante. El audio sigue conectado.';
        this.onChange();
      });
    }
  }

  private canSend(peer: VideoPeer, kind: VoiceVideoKind): boolean {
    const slot = peer.slots?.[kind];
    return Boolean(
      !peer.unusable &&
      slot?.mid !== null &&
      slot?.currentDirection &&
      ['sendrecv', 'sendonly'].includes(slot.currentDirection) &&
      peer.channel?.readyState === 'open',
    );
  }

  /** Serialize per peer as well as per source: a newcomer attachment must not
   * finish after a later detach. Recheck ownership when queued work starts.
   */
  private replace(
    id: string,
    peer: VideoPeer,
    kind: VoiceVideoKind,
    track: MediaStreamTrack | null,
  ) {
    const work = peer.publications.then(async () => {
      if (!this.current(id, peer) || !peer.slots) return;
      if (
        track &&
        (this[kind].snapshot.track !== track || !this.canSend(peer, kind))
      )
        return;
      try {
        await replaceVoiceVideoTrack(peer.slots[kind], track);
      } catch (error) {
        if (this.current(id, peer)) throw error;
      }
    });
    peer.publications = work.catch(() => undefined);
    return work;
  }

  private async publish(
    kind: VoiceVideoKind,
    track: MediaStreamTrack | null,
  ): Promise<void> {
    const peers = [...this.peers].filter(([, peer]) =>
      track ? this.canSend(peer, kind) : Boolean(peer.slots),
    );
    const results = await Promise.allSettled(
      peers.map(([id, peer]) => this.replace(id, peer, kind, track)),
    );
    if (!results.some((result) => result.status === 'rejected')) return;
    // Partial publication cannot leave another peer sending the rejected source.
    if (track)
      await Promise.allSettled(
        peers.map(([id, peer]) => this.replace(id, peer, kind, null)),
      );
    throw new Error('video_publication_failed');
  }

  removePeer(id: string): void {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    for (const received of Object.values(peer?.received ?? {})) {
      received.unbind?.();
      received.track?.stop();
    }
    if (peer?.channel) {
      peer.channel.onopen =
        peer.channel.onmessage =
        peer.channel.onclose =
        peer.channel.onerror =
          null;
    }
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    this.camera.close();
    this.screen.close();
    for (const id of this.peers.keys()) this.removePeer(id);
    this.localStreams = {};
  }
}
