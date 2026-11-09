import { randomUUID } from 'expo-crypto';
import { PermissionsAndroid, Platform } from 'react-native';
import { MobileVoiceActivity } from './MobileVoiceActivity';
import { MobileVoiceVideo, type MobileVideoSnapshot } from './MobileVoiceVideo';
import {
  loadNativeVoiceVisibility,
  type NativeVoiceVisibility,
} from './nativeVoiceVisibility';
import type {
  MediaStream,
  MediaStreamTrack,
  RTCPeerConnection,
  RTCIceCandidate,
  RTCRtpTransceiver,
} from 'react-native-webrtc';
import {
  VoiceMicrophone,
  claimConversationAudio,
  type VoiceMicrophoneSnapshot,
  getActiveSession,
  parseVoiceEvent,
  type VoiceEvent,
  type VoiceParticipant,
  type VoiceSignal,
} from '@discordia/shared';

export type MobileVoiceSnapshot = Readonly<{
  status: 'idle' | 'microphone' | 'connecting' | 'joined' | 'left' | 'error';
  participants: readonly VoiceParticipant[];
  participantId?: string;
  locallyMutedParticipants: ReadonlySet<string>;
  speakingParticipants: ReadonlySet<string>;
  connectedPeers: number;
  microphone: VoiceMicrophoneSnapshot;
  video: MobileVideoSnapshot;
  error?: string;
}>;

type NativeRtc = typeof import('react-native-webrtc');
type Ice = { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };
type Peer = {
  connection: RTCPeerConnection;
  pendingIce: Ice[];
};
type Options = Readonly<{
  initialMuted?: boolean;
  apiBaseUrl: string;
  serverId: string;
  channelId: string;
  refreshSession: () => Promise<void>;
  onChange: (snapshot: MobileVoiceSnapshot) => void;
}>;
type NativeSocket = new (
  url: string,
  protocols: string[],
  options: { headers: Record<string, string> },
) => WebSocket;

function socketUrl(apiBaseUrl: string): string {
  const url = new URL('/ws', apiBaseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else throw new Error('Unsupported Gateway URL');
  return url.toString();
}

function roomError(code: string): string {
  if (code === 'voice_forbidden') return 'No tenés permiso para entrar a este canal.';
  if (code === 'voice_stale_participant')
    return 'La participación terminó. Volvé a entrar.';
  return 'La sala no está disponible. Revisá la conexión y reintentá.';
}

/**
 * Own one native voice attempt, including permission, capture and peer cleanup.
 * Shared code validates the wire protocol; Servers decides room access. Native
 * Audio plays independently of the video-only views. This controller follows
 * route focus and activity visibility, except an active screen presentation may
 * continue audio with its native foreground service; each retry replaces it so late
 * native promises cannot revive an old microphone or send old SDP on a new socket.
 */
export class MobileVoiceRoom {
  private releaseAudio?: () => void;
  private readonly activity = new MobileVoiceActivity(() => this.emit());
  private readonly video = new MobileVoiceVideo(() => this.videoChanged());
  private rtc?: NativeRtc;
  private visibility?: NativeVoiceVisibility;
  private visibilitySubscription?: { remove(): void };
  private screenSubscriptions: { remove(): void }[] = [];
  private readonly microphoneState: VoiceMicrophone;
  private socket?: WebSocket;
  private microphone?: MediaStream;
  private participantId?: string;
  private joinRequestId?: string;
  private participants: readonly VoiceParticipant[] = [];
  private peers = new Map<string, Peer>();
  private locallyMutedParticipants = new Set<string>();
  private status: MobileVoiceSnapshot['status'] = 'idle';
  private error?: string;
  private active = false;
  private started = false;
  private canSpeak = true;
  private captureVersion = 0;
  private capturing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private events: Promise<void> = Promise.resolve();
  private seenSignals = new Set<string>();

  constructor(private readonly options: Options) {
    this.microphoneState = new VoiceMicrophone({
      initialMuted: options.initialMuted ?? false,
      channelId: options.channelId,
      getTracks: () => this.microphone?.getAudioTracks() ?? [],
      newRequestId: () => randomUUID(),
      send: command => {
        if (!this.active || this.socket?.readyState !== WebSocket.OPEN) return false;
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
      (!muted && (!this.canSpeak || this.capturing))
    )
      return;
    if (!muted && !this.microphone) {
      void this.captureMicrophone()
        .then(() => {
          if (this.active && this.canSpeak) this.microphoneState.setMuted(false);
        })
        .catch(() => this.fail('No pudimos abrir el micrófono. Volvé a entrar.'));
      return;
    }
    this.microphoneState.setMuted(muted);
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
    for (const receiver of peer.connection.getReceivers()) {
      if (receiver.track?.kind === 'audio') receiver.track.enabled = !muted;
    }
    this.emit();
  }

  /** A native permission dialog may pause a still-visible Android activity.
   * Only that native visibility fact can defer AppState shutdown. Older APKs
   * lack the module and retain conservative shutdown on every background event.
   */
  isNativeVisible(): boolean {
    return this.visibility?.isVisible() ?? false;
  }

  /** Only an already-running presentation may outlive the visible activity.
   * Pending consent is not permission to remain in the background. Route exit,
   * lock and destruction still terminate the attempt through their own hooks.
   */
  keepsScreenCallAlive(): boolean {
    return this.active && this.video.keepsCallAlive;
  }

  setScreen(enabled: boolean): void {
    if (this.active && this.status === 'joined' && this.rtc)
      this.video.setScreen(enabled, !!this.microphone);
  }

  private background(): void {
    if (!this.keepsScreenCallAlive()) {
      this.close('La app pasó a segundo plano. Volvé a unirte para hablar.');
      return;
    }
    this.setCamera(false);
  }

  private videoChanged(): void {
    const screen = this.video.snapshot.screen;
    if (
      this.active &&
      this.visibility &&
      !this.visibility.isVisible() &&
      !this.keepsScreenCallAlive() &&
      screen.status !== 'starting'
    ) {
      this.close('Terminó la pantalla compartida. Volvé a unirte para hablar.');
      return;
    }
    this.emit();
  }

  /** Camera is an explicit admitted action, independent of microphone mute. */
  setCamera(enabled: boolean): void {
    if (this.active && this.status === 'joined' && this.rtc)
      this.video.setCamera(enabled, this.rtc);
  }

  /** Authenticate explicit participation before requesting recording permission. */
  async join(): Promise<void> {
    if (this.started) return;
    this.started = this.active = true;
    this.releaseAudio = claimConversationAudio(() => this.leave());
    try {
      this.rtc = await import('react-native-webrtc');
      this.video.prepare(this.rtc);
      const visibility = await loadNativeVoiceVisibility();
      if (!this.active) return;
      this.visibility = visibility ?? undefined;
      this.video.prepare(this.rtc, this.visibility);
      this.visibilitySubscription = visibility?.addListener('background', () =>
        this.background(),
      );
      if (visibility?.startScreenAudio) {
        this.screenSubscriptions = ['locked', 'destroyed'].map(event =>
          visibility.addListener(event as 'locked' | 'destroyed', () => this.close()),
        );
      }
      if (visibility && !visibility.isVisible()) {
        this.close();
        return;
      }
    } catch {
      this.fail('Voz necesita la compilación nativa de Discordia.');
      return;
    }
    if (!this.active) return;
    try {
      await this.connect();
    } catch {
      this.fail('No pudimos conectar. Revisá tu sesión y volvé a intentar.');
    }
  }

  /** Capture only after admission; late device results cannot revive revoked audio. */
  private async captureMicrophone(): Promise<void> {
    if (this.capturing || !this.active || !this.canSpeak) return;
    this.capturing = true;
    const version = this.captureVersion;
    try {
      if (!(await this.requestRecordingPermission(version))) return;
      await this.video.prepareMicrophone();
      if (!this.active || !this.canSpeak || version !== this.captureVersion) return;
      try {
        const stream = await this.rtc!.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        if (!this.active || !this.canSpeak || version !== this.captureVersion) {
          this.releaseMicrophone(stream);
          return;
        }
        this.microphone = stream;
        if (!this.microphoneState.prepare()) {
          this.fail(
            'El micrófono no está disponible. Revisá el dispositivo y reintentá.',
          );
          return;
        }
      } catch {
        if (this.active && this.canSpeak && version === this.captureVersion)
          this.fail('No pudimos abrir el micrófono. Revisá el dispositivo y reintentá.');
        return;
      }

      if (!this.active || !this.canSpeak || version !== this.captureVersion) return;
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

  /** Recording is separate from listening; a late permission dialog grants no new attempt. */
  private async requestRecordingPermission(version: number): Promise<boolean> {
    try {
      const granted =
        Platform.OS !== 'android' ||
        (await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        )) === PermissionsAndroid.RESULTS.GRANTED;
      if (!this.active || !this.canSpeak || version !== this.captureVersion) return false;
      if (!granted)
        this.fail('Permití el micrófono en Ajustes de Android y volvé a intentar.');
      return granted;
    } catch {
      if (this.active && this.canSpeak && version === this.captureVersion)
        this.fail('No pudimos solicitar el micrófono. Volvé a entrar.');
      return false;
    }
  }

  /** Permission frames bypass queued negotiation so a pending capture is fenced immediately. */
  private observePermission(event: VoiceEvent): void {
    if (event.type === 'voice_left' && event.participant_id === this.participantId) {
      this.fail('Perdiste acceso a este canal de voz.');
      return;
    }
    if (event.type === 'error' && event.code === 'voice_forbidden') {
      this.fail(roomError(event.code));
      return;
    }
    const participant =
      event.type === 'voice_joined' &&
      event.request_id === this.joinRequestId &&
      this.sameRoom(event)
        ? event.participant
        : event.type === 'voice_participants' && this.sameRoom(event)
          ? event.participants.find(p => p.participant_id === this.participantId)
          : undefined;
    if (!participant) return;
    const canSpeak = participant.can_speak !== false;
    if (canSpeak !== this.canSpeak) this.captureVersion += 1;
    this.canSpeak = canSpeak;
    this.microphoneState.setCanSpeak(canSpeak);
    if (!canSpeak) {
      if (this.microphone) this.releaseMicrophone(this.microphone);
      this.microphone = undefined;
    }
  }

  /** Refresh before handshake; only the access token enters the native header. */
  private async connect(): Promise<void> {
    let session = getActiveSession();
    const expiry = session ? Date.parse(session.accessTokenExpiresAt) : NaN;
    if (!session || !Number.isFinite(expiry) || expiry <= Date.now() + 10_000) {
      await this.options.refreshSession();
      session = getActiveSession();
    }
    if (!this.active) return;
    if (!session?.accessToken) throw new Error('Session unavailable');
    const Constructor = globalThis.WebSocket as unknown as NativeSocket;
    this.socket = new Constructor(socketUrl(this.options.apiBaseUrl), [], {
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    this.socket.addEventListener('message', event => this.queueEvent(event.data));
    this.socket.addEventListener('error', () =>
      this.fail('No pudimos abrir la conexión de voz.'),
    );
    this.socket.addEventListener('close', () =>
      this.fail('La conexión se cerró. Volvé a entrar.'),
    );
    this.update('connecting');
    this.timer = setTimeout(() => this.fail('La sala no respondió. Reintentá.'), 10_000);
  }

  private queueEvent(raw: unknown): void {
    const event = parseVoiceEvent(raw);
    if (!event) return;
    this.observePermission(event);
    this.events = this.events
      .then(() => this.handle(event))
      .catch(() => this.fail('No pudimos conectar el audio. Volvé a entrar.'));
  }

  /** Transport readiness precedes room admission; neither grants a login session. */
  private async handleAdmission(event: VoiceEvent): Promise<boolean> {
    if (event.type === 'connected' && !this.joinRequestId) {
      this.joinRequestId = randomUUID();
      this.send({
        type: 'voice_join',
        supports_listen_only: true,
        request_id: this.joinRequestId,
        muted: this.microphoneState.snapshot.muted,
        server_id: this.options.serverId,
        channel_id: this.options.channelId,
      });
      return true;
    } else if (event.type === 'voice_joined') {
      if (event.request_id !== this.joinRequestId || !this.sameRoom(event)) return true;
      this.microphoneState.admitted(event.participant);
      this.participantId = event.participant.participant_id;
      this.participants = [event.participant];
      if (this.canSpeak) await this.captureMicrophone();
      if (!this.active) return true;
      clearTimeout(this.timer);
      this.activity.start();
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
      if (this.participantId && this.sameRoom(event))
        await this.applyRoster(event.participants);
    } else if (event.type === 'voice_signal') {
      await this.handleSignal(event);
    } else if (event.type === 'voice_left') {
      if (event.participant_id === this.participantId) {
        this.fail(
          event.reason === 'access_revoked'
            ? 'Perdiste acceso al canal. Revisá tus permisos antes de volver.'
            : 'La participación terminó. Volvé al servidor o reintentá.',
        );
      } else {
        this.removePeer(event.participant_id);
        this.emit();
      }
    } else if (event.type === 'error') {
      if (event.code === 'voice_peer_unavailable' && this.participantId) return;
      if (
        !event.request_id ||
        event.request_id === this.joinRequestId ||
        this.participantId
      )
        this.fail(roomError(event.code));
    }
  }

  private sameRoom(event: { server_id: string; channel_id: string }): boolean {
    return (
      event.server_id === this.options.serverId &&
      event.channel_id === this.options.channelId
    );
  }

  /** Rosters replace previous snapshots, even when remote discovery arrives late. */
  private async applyRoster(participants: readonly VoiceParticipant[]): Promise<void> {
    const self = this.participantId;
    if (!self) return;
    this.participants = participants;
    const others = new Set(
      participants.map(p => p.participant_id).filter(id => id !== self),
    );
    for (const id of this.peers.keys()) if (!others.has(id)) this.removePeer(id);
    for (const id of others) {
      if (!this.active) return;
      if (this.peers.has(id)) continue;
      const peer = this.makePeer(id);
      // Same offer owner as Web; both clients use participant IDs, not user IDs.
      if (self < id) await this.offer(id, peer);
    }
    if (this.active) this.emit();
  }

  private makePeer(id: string): Peer {
    const connection = new this.rtc!.RTCPeerConnection({ iceServers: [] });
    this.microphone
      ?.getAudioTracks()
      .forEach(track => connection.addTrack(track, this.microphone!));
    if (!this.microphone) connection.addTransceiver('audio', { direction: 'sendrecv' });
    const peer = {
      connection,
      pendingIce: [],
    };
    this.peers.set(id, peer);
    this.video.addPeer(id, connection, this.participantId! < id);
    connection.onicecandidate = (event: unknown) => {
      // The module's published declarations omit its vendored event base types.
      const { candidate } = event as unknown as { candidate: RTCIceCandidate | null };
      if (!this.currentPeer(id, peer)) return;
      this.sendSignal(id, {
        type: 'ice',
        candidate: candidate?.candidate ?? '',
        sdp_mid: candidate?.sdpMid ?? null,
        sdp_mline_index: candidate?.sdpMLineIndex ?? null,
      });
    };
    connection.ontrack = (event: unknown) => {
      if (!this.currentPeer(id, peer)) return;
      const { track, transceiver } = event as {
        track: MediaStreamTrack;
        transceiver?: RTCRtpTransceiver;
      };
      // Native playback has no audio element; control the received track itself.
      if (track.kind === 'audio') track.enabled = !this.locallyMutedParticipants.has(id);
      else this.video.receiveTrack(id, track, transceiver);
      this.emit();
    };
    connection.onconnectionstatechange = () => {
      if (!this.currentPeer(id, peer)) return;
      if (connection.connectionState === 'failed')
        this.fail('El audio perdió la conexión. Volvé a entrar.');
      else this.emit();
    };
    return peer;
  }

  private currentPeer(id: string, peer: Peer): boolean {
    return this.active && this.peers.get(id) === peer;
  }

  private async offer(id: string, peer: Peer): Promise<void> {
    const offer = await peer.connection.createOffer();
    if (!this.currentPeer(id, peer)) return;
    await peer.connection.setLocalDescription(offer);
    if (offer.sdp && this.currentPeer(id, peer))
      this.sendSignal(id, { type: 'offer', sdp: offer.sdp });
  }

  /** Only this participation consumes signals; IDs deduplicate its bounded window. */
  private async handleSignal(
    event: Extract<VoiceEvent, { type: 'voice_signal' }>,
  ): Promise<void> {
    if (
      !this.participantId ||
      event.channel_id !== this.options.channelId ||
      event.target_id !== this.participantId ||
      event.participant_id === this.participantId ||
      this.seenSignals.has(event.request_id)
    )
      return;
    this.seenSignals.add(event.request_id);
    if (this.seenSignals.size > 256)
      this.seenSignals.delete(this.seenSignals.values().next().value!);
    const peer =
      this.peers.get(event.participant_id) ?? this.makePeer(event.participant_id);
    await this.receiveSignal(event.participant_id, peer, event.signal);
  }

  /** Native WebRTC ignores empty ICE; queue other candidates until remote SDP exists. */
  private async receiveSignal(
    id: string,
    peer: Peer,
    signal: VoiceSignal,
  ): Promise<void> {
    const connection = peer.connection;
    if (signal.type === 'ice') {
      if (!signal.candidate) return;
      const candidate = {
        candidate: signal.candidate,
        sdpMid: signal.sdp_mid ?? null,
        sdpMLineIndex: signal.sdp_mline_index ?? null,
      };
      if (connection.remoteDescription) await connection.addIceCandidate(candidate);
      else peer.pendingIce.push(candidate);
      return;
    }
    if (signal.type === 'answer' && connection.signalingState !== 'have-local-offer')
      return;
    if (
      signal.type === 'offer' &&
      (this.participantId! < id || connection.signalingState !== 'stable')
    )
      return;
    await connection.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    if (!this.currentPeer(id, peer)) return;
    await this.video.negotiated(id, signal.type === 'offer');
    if (!this.currentPeer(id, peer)) return;
    for (const candidate of peer.pendingIce.splice(0)) {
      await connection.addIceCandidate(candidate);
      if (!this.currentPeer(id, peer)) return;
    }
    if (signal.type === 'offer') {
      const answer = await connection.createAnswer();
      if (!this.currentPeer(id, peer)) return;
      await connection.setLocalDescription(answer);
      if (this.currentPeer(id, peer)) await this.video.negotiated(id, false);
      if (answer.sdp && this.currentPeer(id, peer))
        this.sendSignal(id, { type: 'answer', sdp: answer.sdp });
    }
  }

  private sendSignal(targetId: string, signal: VoiceSignal): void {
    if (!this.active || !this.participantId || !this.peers.has(targetId)) return;
    this.send({
      type: 'voice_signal',
      request_id: randomUUID(),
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
    const peer = this.peers.get(id);
    this.peers.delete(id);
    this.video.removePeer(id);
    this.locallyMutedParticipants.delete(id);
    this.activity.remove(id);
    peer?.connection.close();
  }

  /** Bind meters to current RTP owners, never account IDs or presence previews.
   * One sender is enough for our shared microphone; every receiver measures its
   * own remote participant. Mute/permission changes retire pending measurements
   * immediately, and selecting another sender resets the local baseline.
   */
  private syncActivitySources(): void {
    if (this.participantId) {
      const sender = [...this.peers.values()]
        .flatMap(peer => peer.connection.getSenders())
        .find(sender => sender.track?.kind === 'audio');
      this.activity.setSource(
        this.participantId,
        this.microphoneState.snapshot.muted || !this.canSpeak ? undefined : sender,
        true,
      );
    }
    for (const [id, peer] of this.peers) {
      const participant = this.participants.find(item => item.participant_id === id);
      const unavailable =
        participant?.muted ||
        participant?.can_speak === false ||
        this.locallyMutedParticipants.has(id);
      const receiver = peer.connection
        .getReceivers()
        .find(receiver => receiver.track?.kind === 'audio');
      this.activity.setSource(id, unavailable ? undefined : receiver);
    }
  }

  private emit(): void {
    this.syncActivitySources();
    this.options.onChange({
      status: this.status,
      participants: [...this.participants],
      participantId: this.participantId,
      locallyMutedParticipants: new Set(this.locallyMutedParticipants),
      speakingParticipants: this.activity.participants,
      connectedPeers: [...this.peers.values()].filter(
        p => p.connection.connectionState === 'connected',
      ).length,
      microphone: this.microphoneState.snapshot,
      video: this.video.snapshot,
      error: this.error,
    });
  }

  private update(status: MobileVoiceSnapshot['status']): void {
    this.status = status;
    this.emit();
  }

  private fail(message: string): void {
    if (!this.active) return;
    this.stop();
    this.error = message;
    this.update('error');
  }

  close(message?: string): void {
    this.stop();
    this.error = message;
    this.update('idle');
  }

  /**
   * Stop native audio immediately, without waiting for server confirmation. The
   * dedicated voice socket closes too, providing disconnect cleanup if leave is
   * lost; messaging and the login session keep their independent lifetimes.
   */
  leave(): void {
    this.stop();
    this.error = undefined;
    this.update('left');
  }

  private releaseMicrophone(stream: MediaStream): void {
    stream.getTracks().forEach(track => track.stop());
    stream.release();
  }

  /** Stop capture and native peers too: socket closure cannot terminate peer media. */
  private stop(): void {
    this.releaseAudio?.();
    this.releaseAudio = undefined;
    this.active = false;
    this.visibilitySubscription?.remove();
    this.visibilitySubscription = undefined;
    this.visibility = undefined;
    for (const subscription of this.screenSubscriptions) subscription.remove();
    this.screenSubscriptions = [];
    this.video.close();
    this.activity.stop();
    this.captureVersion += 1;
    this.microphoneState.close();
    clearTimeout(this.timer);
    for (const id of this.peers.keys()) this.removePeer(id);
    if (this.microphone) this.releaseMicrophone(this.microphone);
    this.microphone = undefined;
    try {
      if (this.participantId)
        this.send({
          type: 'voice_leave',
          request_id: randomUUID(),
          participant_id: this.participantId,
        });
    } catch {
      // Native writes can fail during disconnect. Audio is already released;
      // closing the dedicated socket remains the backend cleanup fallback.
    }
    this.socket?.close();
    this.socket = undefined;
    this.participantId = undefined;
    this.participants = [];
    this.locallyMutedParticipants.clear();
    this.seenSignals.clear();
  }
}
