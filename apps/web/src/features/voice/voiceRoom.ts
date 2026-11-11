import {
  VoiceMicrophone,
  claimConversationAudio,
  reserveVoiceVideoSlots,
  negotiatedVoiceVideoSlots,
  prepareVoiceVideoAnswer,
  type VoiceVideoSlots,
  type VoiceVideoSnapshot,
  type VoiceMicrophoneSnapshot,
  getActiveSession,
  parseVoiceEvent,
  type VoiceEvent,
  type VoiceParticipant,
  type VoiceSignal,
} from '@discordia/shared';
import { VoiceActivity } from './VoiceActivity';
import { VoiceVideo } from './VoiceVideo';

export type VoiceRoomSnapshot = Readonly<{
  status: 'idle' | 'microphone' | 'connecting' | 'joined' | 'left' | 'error';
  participants: readonly VoiceParticipant[];
  participantId?: string;
  locallyMutedParticipants: ReadonlySet<string>;
  remoteStreams: ReadonlyMap<string, MediaStream>;
  camera?: VoiceVideoSnapshot<MediaStreamTrack>;
  cameraError?: string;
  localCamera?: MediaStream;
  remoteCameras?: ReadonlyMap<string, MediaStream>;
  screen?: VoiceVideoSnapshot<MediaStreamTrack>;
  screenError?: string;
  localScreen?: MediaStream;
  remoteScreens?: ReadonlyMap<string, MediaStream>;
  speakingParticipants?: ReadonlySet<string>;
  connectedPeers: number;
  microphone: VoiceMicrophoneSnapshot;
  error?: string;
}>;

type Peer = {
  connection: RTCPeerConnection;
  pendingIce: RTCIceCandidateInit[];
  video?: VoiceVideoSlots<RTCRtpTransceiver>;
};
type RoomOptions = Readonly<{
  initialMuted?: boolean;
  initialDeafened?: boolean;
  apiBaseUrl: string;
  serverId: string;
  channelId: string;
  refreshSession: () => Promise<void>;
  onChange: (snapshot: VoiceRoomSnapshot) => void;
}>;

function socketUrl(apiBaseUrl: string): string {
  const url = new URL('/ws', apiBaseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else throw new Error('Unsupported Gateway URL');
  return url.toString();
}

function microphoneError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'Permití el micrófono en el navegador para entrar a voz.';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'No encontramos un micrófono. Conectá uno y reintentá.';
  }
  return 'No pudimos abrir el micrófono. Revisá el dispositivo y reintentá.';
}

function serverError(code: string): string {
  if (code === 'voice_forbidden')
    return 'No tenés permiso para entrar a este canal de voz.';
  if (code === 'voice_stale_participant')
    return 'La participación anterior terminó. Volvé a entrar.';
  if (code === 'voice_peer_unavailable')
    return 'La otra persona ya no está disponible. Reintentá la llamada.';
  return 'La sala de voz no está disponible. Reintentá más tarde.';
}

function leaveError(reason: string): string {
  if (reason === 'access_revoked')
    return 'Perdiste acceso a este canal de voz. Revisá tus permisos antes de volver a entrar.';
  if (reason === 'channel_deleted')
    return 'Este canal de voz ya no existe. Volvé al servidor.';
  return 'Saliste de la sala de voz. Volvé a entrar.';
}

/**
 * Own one browser voice attempt from the user's join action through cleanup.
 * Gateway authenticates the socket, while Communications and Servers decide room
 * admission. The temporary participant ID is used only for peer negotiation;
 * it is never the login session ID. A socket close alone cannot stop established
 * peer audio, so every exit path must also close peers and stop microphone tracks.
 */
export class WebVoiceRoom {
  private releaseAudio?: () => void;
  private readonly video = new VoiceVideo(() => this.emit());
  private readonly activity = new VoiceActivity(() => this.emit());
  private readonly microphoneState: VoiceMicrophone;
  private socket?: WebSocket;
  private microphone?: MediaStream;
  private participantId?: string;
  private joinRequestId?: string;
  private participants: readonly VoiceParticipant[] = [];
  private peers = new Map<string, Peer>();
  private locallyMutedParticipants = new Set<string>();
  private remoteStreams = new Map<string, MediaStream>();
  private status: VoiceRoomSnapshot['status'] = 'idle';
  private error?: string;
  private active = false;
  private started = false;
  private canSpeak = true;
  private captureVersion = 0;
  private capturing = false;
  private audioChoice = 0;
  private timeout?: ReturnType<typeof setTimeout>;
  private events: Promise<void> = Promise.resolve();
  private seenSignalIds = new Set<string>();

  constructor(private readonly options: RoomOptions) {
    this.microphoneState = new VoiceMicrophone({
      initialMuted: options.initialMuted ?? false,
      initialDeafened: options.initialDeafened ?? false,
      channelId: options.channelId,
      getTracks: () => this.microphone?.getAudioTracks() ?? [],
      newRequestId: () => crypto.randomUUID(),
      send: (command) => {
        if (!this.active || this.socket?.readyState !== WebSocket.OPEN)
          return false;
        this.socket.send(JSON.stringify(command));
        return true;
      },
      onChange: () => this.emit(),
    });
  }

  setMuted(muted: boolean): void {
    if (
      !this.active ||
      this.status !== 'joined' ||
      (!muted &&
        (!this.canSpeak ||
          this.capturing ||
          this.microphoneState.snapshot.announcement === 'pending'))
    )
      return;
    const choice = ++this.audioChoice;
    if (!muted && !this.microphone) {
      void this.captureMicrophone()
        .then(() => {
          if (this.active && this.canSpeak && choice === this.audioChoice)
            this.microphoneState.setMuted(false);
        })
        .catch(() =>
          this.fail('No pudimos abrir el micrófono. Volvé a entrar.'),
        );
      return;
    }
    this.microphoneState.setMuted(muted);
  }

  /** A later silence choice also cancels unmute after delayed capture consent. */
  setDeafened(deafened: boolean): void {
    if (!this.active || this.status !== 'joined') return;
    this.audioChoice += 1;
    this.microphoneState.setDeafened(deafened);
  }

  /** Sharing requires room admission, independently of microphone mute. */
  setScreen(enabled: boolean): void {
    if (this.active && this.status === 'joined') this.video.setScreen(enabled);
  }

  /** Camera capture is independent of speak permission and microphone mute.
   * Admission is required; toggling never replaces the audio sender.
   */
  setCamera(enabled: boolean): void {
    if (this.active && this.status === 'joined') this.video.setCamera(enabled);
  }

  /**
   * Silence only this client's received audio, without changing the sender's
   * microphone or signaling. Keep the peer alive so unmute needs no negotiation.
   * The temporary participant owns the choice; removal or call exit forgets it.
   */
  setParticipantMuted(id: string, muted: boolean): void {
    const peer = this.peers.get(id);
    if (!this.active || this.status !== 'joined' || !peer) return;
    if (muted) this.locallyMutedParticipants.add(id);
    else this.locallyMutedParticipants.delete(id);
    for (const track of this.remoteStreams.get(id)?.getAudioTracks() ?? [])
      track.enabled = !muted;
    this.emit();
  }

  /** Ask for audio only after a user action; admission still belongs to Servers. */
  async join(): Promise<void> {
    if (this.started) return;
    this.started = this.active = true;
    this.releaseAudio = claimConversationAudio(() => this.leave());
    if (!globalThis.RTCPeerConnection) {
      this.fail('Este navegador no permite llamadas de voz.');
      return;
    }
    this.activity.start();
    try {
      await this.connect();
    } catch {
      this.fail(
        'No pudimos abrir la conexión de voz. Revisá tu sesión y reintentá.',
      );
    }
  }

  /** Capture only after admission; late device results cannot revive revoked audio.
   * Register every accepted capture with the meter, including explicit unmute
   * after speech permission returns. That replacement is a new audio stream.
   */
  private async captureMicrophone(): Promise<void> {
    if (this.capturing || !this.active || !this.canSpeak) return;
    this.capturing = true;
    const version = this.captureVersion;
    try {
      try {
        const microphone = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        if (!this.active || !this.canSpeak || version !== this.captureVersion) {
          microphone.getTracks().forEach((track) => track.stop());
          return;
        }
        this.microphone = microphone;
        if (!this.microphoneState.prepare()) {
          this.fail(
            'El micrófono no está disponible. Revisá el dispositivo y reintentá.',
          );
          return;
        }
      } catch (error) {
        if (this.active && this.canSpeak && version === this.captureVersion)
          this.fail(microphoneError(error));
        return;
      }

      if (!this.active || !this.canSpeak || version !== this.captureVersion)
        return;
      if (this.participantId && this.microphone)
        this.activity.add(this.participantId, this.microphone);
      const track = this.microphone?.getAudioTracks()[0];
      if (track)
        for (const peer of this.peers.values()) {
          const sender = peer.connection.getSenders()[0];
          if (sender) await sender.replaceTrack(track);
        }
      this.emit();
    } finally {
      this.capturing = false;
    }
  }

  /** Permission frames bypass queued negotiation so a pending capture is fenced immediately. */
  private observePermission(event: VoiceEvent): void {
    if (
      event.type === 'voice_left' &&
      event.participant_id === this.participantId
    ) {
      this.fail(leaveError(event.reason));
      return;
    }
    if (event.type === 'error' && event.code === 'voice_forbidden') {
      this.fail(serverError(event.code));
      return;
    }
    const participant =
      event.type === 'voice_joined' &&
      event.request_id === this.joinRequestId &&
      this.sameRoom(event)
        ? event.participant
        : event.type === 'voice_participants' && this.sameRoom(event)
          ? event.participants.find(
              (p) => p.participant_id === this.participantId,
            )
          : undefined;
    if (!participant) return;
    const canSpeak = participant.can_speak !== false;
    if (canSpeak !== this.canSpeak) this.captureVersion += 1;
    this.canSpeak = canSpeak;
    this.microphoneState.setCanSpeak(canSpeak);
    if (!canSpeak) {
      if (this.participantId) this.activity.remove(this.participantId);
      this.microphone?.getTracks().forEach((track) => track.stop());
      this.microphone = undefined;
    }
  }

  /** Refresh only before a new handshake; an open socket is not reauthenticated. */
  private async connect(): Promise<void> {
    let session = getActiveSession();
    if (
      !session ||
      Date.parse(session.accessTokenExpiresAt) <= Date.now() + 10_000
    ) {
      await this.options.refreshSession();
      session = getActiveSession();
    }
    if (!this.active || !session?.accessToken)
      throw new Error('Session unavailable');
    this.socket = new WebSocket(socketUrl(this.options.apiBaseUrl), [
      'discordia.auth.v1',
      `discordia.jwt.${session.accessToken}`,
    ]);
    this.socket.addEventListener('open', () => {
      if (this.socket?.protocol !== 'discordia.auth.v1') {
        this.fail('Gateway no confirmó la conexión de voz.');
      }
    });
    this.socket.addEventListener('message', (event) =>
      this.queueEvent(event.data),
    );
    this.socket.addEventListener('error', () =>
      this.fail('No pudimos abrir la conexión de voz.'),
    );
    this.socket.addEventListener('close', () => {
      if (this.active)
        this.fail('La conexión de voz se cerró. Volvé a entrar.');
    });
    this.update('connecting');
    this.timeout = setTimeout(
      () => this.fail('La sala no respondió. Reintentá la conexión.'),
      10_000,
    );
  }

  private queueEvent(raw: unknown): void {
    const event = parseVoiceEvent(raw);
    if (!event) return;
    this.observePermission(event);
    this.events = this.events
      .then(() => this.handle(event))
      .catch(() =>
        this.fail('No pudimos negociar el audio. Reintentá la llamada.'),
      );
  }

  /** Transport readiness precedes room admission; neither grants a login session. */
  private async handleAdmission(event: VoiceEvent): Promise<boolean> {
    if (event.type === 'connected') {
      this.joinRequestId = crypto.randomUUID();
      this.send({
        type: 'voice_join',
        supports_listen_only: true,
        request_id: this.joinRequestId,
        muted: this.microphoneState.snapshot.muted,
        deafened: this.microphoneState.snapshot.deafened,
        server_id: this.options.serverId,
        channel_id: this.options.channelId,
      });
      return true;
    } else if (event.type === 'voice_joined') {
      if (event.request_id !== this.joinRequestId || !this.sameRoom(event))
        return true;
      this.microphoneState.admitted(event.participant);
      this.participantId = event.participant.participant_id;
      this.participants = [event.participant];
      if (this.canSpeak) await this.captureMicrophone();
      if (!this.active) return true;
      clearTimeout(this.timeout);
      this.update('joined');

      return true;
    }
    return false;
  }

  private async handle(event: VoiceEvent): Promise<void> {
    if (!this.active || (await this.handleAdmission(event))) return;
    if (event.type === 'voice_microphone_set') {
      this.microphoneState.accept(event);
    } else if (
      event.type === 'error' &&
      event.code === 'invalid_voice_command' &&
      this.microphoneState.handleError(event.request_id)
    ) {
      return;
    } else if (event.type === 'voice_participants') {
      if (!this.participantId || !this.sameRoom(event)) return;
      await this.applyRoster(event.participants);
    } else if (event.type === 'voice_signal') {
      await this.handleSignal(event);
    } else if (event.type === 'voice_left') {
      if (event.participant_id === this.participantId)
        this.fail(leaveError(event.reason));
      else this.removePeer(event.participant_id);
    } else if (
      event.type === 'error' &&
      event.code === 'voice_peer_unavailable' &&
      this.participantId
    ) {
      // ICE can still be in flight when a peer leaves. The roster removes it.
      return;
    } else if (
      event.type === 'error' &&
      (!event.request_id ||
        event.request_id === this.joinRequestId ||
        this.participantId)
    ) {
      this.fail(serverError(event.code));
    }
  }

  /** Validate the current signal target and deduplicate only this participation. */
  private async handleSignal(
    event: Extract<VoiceEvent, { type: 'voice_signal' }>,
  ): Promise<void> {
    if (
      !this.participantId ||
      event.channel_id !== this.options.channelId ||
      event.target_id !== this.participantId
    )
      return;
    if (this.seenSignalIds.has(event.request_id)) return;
    this.seenSignalIds.add(event.request_id);
    if (this.seenSignalIds.size > 256) {
      this.seenSignalIds.delete(this.seenSignalIds.values().next().value!);
    }
    await this.receiveSignal(event.participant_id, event.signal);
  }

  private sameRoom(event: { server_id: string; channel_id: string }): boolean {
    return (
      event.server_id === this.options.serverId &&
      event.channel_id === this.options.channelId
    );
  }

  /** Each snapshot replaces the room view; remote discovery can arrive later. */
  private async applyRoster(
    participants: readonly VoiceParticipant[],
  ): Promise<void> {
    const self = this.participantId;
    if (!self) return;
    this.participants = participants;
    const others = new Set(
      participants
        .map((entry) => entry.participant_id)
        .filter((id) => id !== self),
    );
    for (const id of this.peers.keys())
      if (!others.has(id)) this.removePeer(id);
    for (const id of others) {
      if (!this.active) return;
      if (this.peers.has(id)) continue;
      this.makePeer(id);
      if (self < id) await this.offer(id);
    }
    if (this.active) this.emit();
  }

  private makePeer(id: string): Peer {
    const connection = new RTCPeerConnection({ iceServers: [] });
    this.microphone
      ?.getAudioTracks()
      .forEach((track) => connection.addTrack(track, this.microphone!));
    if (!this.microphone)
      connection.addTransceiver('audio', { direction: 'sendrecv' });
    const peer = {
      connection,
      pendingIce: [],
      video:
        this.participantId! < id
          ? reserveVoiceVideoSlots(connection)
          : undefined,
    };
    this.peers.set(id, peer);
    this.video.addPeer(id, connection, this.participantId! < id);
    connection.onicecandidate = ({ candidate }) => {
      if (!this.currentPeer(id, peer)) return;
      this.sendSignal(id, {
        type: 'ice',
        candidate: candidate?.candidate ?? '',
        sdp_mid: candidate?.sdpMid ?? null,
        sdp_mline_index: candidate?.sdpMLineIndex ?? null,
      });
    };
    connection.ontrack = ({ streams, track }) => {
      if (!this.currentPeer(id, peer)) return;
      // Reserved video receivers can emit ontrack before any video capture.
      // Their streams must never replace this participant's audio playback.
      if (track.kind !== 'audio') return;
      const stream = streams[0] ?? new MediaStream([track]);
      // Arrival may follow the click: apply the choice before exposing playback.
      for (const audio of stream.getAudioTracks())
        audio.enabled = !this.locallyMutedParticipants.has(id);
      this.remoteStreams.set(id, stream);
      this.activity.add(id, stream);
      this.emit();
    };
    connection.onconnectionstatechange = () => {
      if (!this.active || this.peers.get(id) !== peer) return;
      if (connection.connectionState === 'failed') {
        this.fail('No se pudo conectar el audio. Reintentá la llamada.');
        return;
      }
      this.emit();
    };
    return peer;
  }

  private currentPeer(id: string, peer: Peer): boolean {
    return this.active && this.peers.get(id) === peer;
  }

  /** Negotiate audio and the reserved video lanes once. Later camera switches
   * replace only their sender track and never restart this offer/answer path.
   */
  private async offer(id: string): Promise<void> {
    const peer = this.peers.get(id);
    if (!peer) return;
    const offer = await peer.connection.createOffer();
    if (!this.active || this.peers.get(id) !== peer) return;
    await peer.connection.setLocalDescription(offer);
    if (offer.sdp && this.peers.get(id) === peer) {
      this.sendSignal(id, { type: 'offer', sdp: offer.sdp });
    }
  }

  /** Queue early ICE until SDP exists, then negotiate only the current peer. */
  private async receiveSignal(id: string, signal: VoiceSignal): Promise<void> {
    const peer = this.peers.get(id) ?? this.makePeer(id);
    const connection = peer.connection;
    if (signal.type === 'ice') {
      const candidate = {
        candidate: signal.candidate,
        sdpMid: signal.sdp_mid ?? null,
        sdpMLineIndex: signal.sdp_mline_index ?? null,
      };
      if (connection.remoteDescription)
        await connection.addIceCandidate(candidate);
      else peer.pendingIce.push(candidate);
      return;
    }
    if (
      signal.type === 'answer' &&
      connection.signalingState !== 'have-local-offer'
    )
      return;
    // The smaller participant initiates; the larger one answers. This avoids glare.
    if (
      signal.type === 'offer' &&
      (this.participantId! < id || connection.signalingState !== 'stable')
    )
      return;
    await connection.setRemoteDescription({
      type: signal.type,
      sdp: signal.sdp,
    });
    if (!this.currentPeer(id, peer)) return;
    peer.video =
      signal.type === 'offer'
        ? prepareVoiceVideoAnswer(connection)
        : negotiatedVoiceVideoSlots(connection);
    for (const candidate of peer.pendingIce.splice(0)) {
      await connection.addIceCandidate(candidate);
      if (!this.currentPeer(id, peer)) return;
    }
    if (signal.type === 'offer') {
      const answer = await connection.createAnswer();
      if (!this.currentPeer(id, peer)) return;
      await connection.setLocalDescription(answer);
      if (answer.sdp && this.peers.get(id) === peer) {
        this.sendSignal(id, { type: 'answer', sdp: answer.sdp });
      }
    }
    if (this.currentPeer(id, peer)) this.video.negotiated(id, peer.video);
  }

  private sendSignal(targetId: string, signal: VoiceSignal): void {
    if (!this.active || !this.participantId || !this.peers.has(targetId))
      return;
    this.send({
      type: 'voice_signal',
      request_id: crypto.randomUUID(),
      participant_id: this.participantId,
      target_id: targetId,
      signal,
    });
  }

  private send(command: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(command));
  }

  private removePeer(id: string): void {
    this.activity.remove(id);
    const peer = this.peers.get(id);
    this.peers.delete(id);
    this.video.removePeer(id);
    this.locallyMutedParticipants.delete(id);
    peer?.connection.close();
    this.remoteStreams
      .get(id)
      ?.getTracks()
      .forEach((track) => track.stop());
    this.remoteStreams.delete(id);
    this.emit();
  }

  private emit(): void {
    this.options.onChange({
      status: this.status,
      participants: [...this.participants],
      participantId: this.participantId,
      locallyMutedParticipants: new Set(this.locallyMutedParticipants),
      remoteStreams: new Map(this.remoteStreams),
      ...this.video.snapshot,
      speakingParticipants: this.activity.participants,
      connectedPeers: [...this.peers.values()].filter(
        ({ connection }) => connection.connectionState === 'connected',
      ).length,
      microphone: this.microphoneState.snapshot,
      error: this.error,
    });
  }

  private update(status: VoiceRoomSnapshot['status']): void {
    this.status = status;
    this.emit();
  }

  private fail(message: string): void {
    if (!this.active) return;
    this.stop();
    this.error = message;
    this.update('error');
  }

  /** Stop local tracks immediately; the socket close also withdraws admission. */
  close(): void {
    this.stop();
    this.error = undefined;
    this.update('idle');
  }

  /**
   * Explicit departure ends audio locally without waiting for voice_left. The
   * voice-only socket also closes so disconnect cleanup can remove admission if
   * the leave command is lost. This does not revoke the separate login session.
   */
  leave(): void {
    this.stop();
    this.error = undefined;
    this.update('left');
  }

  private stop(): void {
    this.releaseAudio?.();
    this.releaseAudio = undefined;
    this.active = false;
    this.captureVersion += 1;
    this.video.close();
    this.activity.stop();
    this.microphoneState.close();
    clearTimeout(this.timeout);
    this.microphone?.getTracks().forEach((track) => track.stop());
    this.microphone = undefined;
    for (const id of this.peers.keys()) this.removePeer(id);
    try {
      if (this.participantId) {
        this.send({
          type: 'voice_leave',
          request_id: crypto.randomUUID(),
          participant_id: this.participantId,
        });
      }
    } catch {
      // Local audio is already off. Socket closure supplies disconnect cleanup
      // if a transport write fails; departure never depends on an acknowledgement.
    }
    this.socket?.close();
    this.socket = undefined;
    this.participantId = undefined;
    this.participants = [];
    this.locallyMutedParticipants.clear();
    this.remoteStreams.clear();
    this.seenSignalIds.clear();
  }
}
