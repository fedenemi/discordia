/** Native camera and peer video resources for one foreground voice attempt.
 * Shared owns capture races and source independence. This adapter owns Android
 * permission, native stream containers, negotiated peer lanes and display state.
 * It never replaces audio or treats a video error as a failed voice call.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import type {
  MediaStream,
  MediaStreamTrack,
  RTCPeerConnection,
  RTCRtpTransceiver,
} from 'react-native-webrtc';
import {
  VoiceVideoSource,
  VOICE_VIDEO_OFF,
  VOICE_VIDEO_STATE_CHANNEL,
  isVoiceVideoStateChannel,
  parseVoiceVideoState,
  prepareVoiceVideoAnswer,
  negotiatedVoiceVideoSlots,
  reserveVoiceVideoSlots,
  replaceVoiceVideoTrack,
  voiceVideoKindForMid,
  type VoiceVideoSlots,
  type VoiceVideoState,
  type VoiceVideoSnapshot,
} from '@discordia/shared';

type NativeRtc = typeof import('react-native-webrtc');
type StateChannel = ReturnType<RTCPeerConnection['createDataChannel']>;
type TrackEvents = {
  addEventListener(name: 'ended' | 'mute' | 'unmute', listener: () => void): void;
  removeEventListener(name: 'ended' | 'mute' | 'unmute', listener: () => void): void;
};
type VideoPeer = {
  connection: RTCPeerConnection;
  slots?: VoiceVideoSlots<RTCRtpTransceiver>;
  channel?: StateChannel;
  state: VoiceVideoState;
  usable: boolean;
  ready: boolean;
  tracks: Map<RTCRtpTransceiver, MediaStreamTrack>;
  stream?: MediaStream;
  track?: MediaStreamTrack;
  unbind?: () => void;
  publications: Promise<unknown>;
};

export type MobileVideoSnapshot = Readonly<{
  camera: VoiceVideoSnapshot<MediaStreamTrack>;
  localCameraUrl?: string;
  remoteCameraUrls: ReadonlyMap<string, string>;
  error?: string;
}>;

/** Each participant owns its native views; the login identity never labels media.
 * Peer callbacks are fenced by identity and local capture by Shared's revision.
 * A new peer receives the current source only after negotiation and a usable
 * state channel. Camera-off stops capture immediately, before asynchronous detach.
 */
export class MobileVoiceVideo {
  private readonly peers = new Map<string, VideoPeer>();
  private readonly camera: VoiceVideoSource<MediaStreamTrack>;
  private rtc?: NativeRtc;
  private local?: MediaStream;
  private active = true;
  private revision = 0;
  private error?: string;
  private recovering = false;

  constructor(private readonly onChange: () => void) {
    this.camera = new VoiceVideoSource(
      track => this.publish(track),
      () => this.changed(),
    );
  }

  get snapshot(): MobileVideoSnapshot {
    const remoteCameraUrls = new Map<string, string>();
    for (const [id, peer] of this.peers) {
      if (
        peer.usable &&
        peer.state.camera &&
        peer.track?.readyState === 'live' &&
        !peer.track.muted &&
        peer.stream
      )
        remoteCameraUrls.set(id, peer.stream.toURL());
    }
    return {
      camera: this.camera.snapshot,
      localCameraUrl:
        this.camera.snapshot.status === 'on' ? this.local?.toURL() : undefined,
      remoteCameraUrls,
      error: this.error,
    };
  }

  /** Only the room's explicit admitted action calls this; microphone permission
   * and mute are independent. Stopping also fences an outstanding permission
   * dialog before it can open a device. Shared releases a late acquired stream.
   */
  setCamera(enabled: boolean, rtc: NativeRtc): void {
    if (!this.active) return;
    this.rtc = rtc;
    if (!enabled) {
      this.revision += 1;
      this.camera.stop();
    } else if ([...this.peers.values()].some(peer => !peer.usable)) {
      this.error = 'El video no está disponible. Volvé a entrar para usar la cámara.';
      this.onChange();
    } else if (!this.camera.snapshot.pending && !this.camera.snapshot.track) {
      this.error = undefined;
      this.recovering = false;
      const revision = ++this.revision;
      void this.camera.start(() => this.capture(revision));
    }
  }

  private async capture(revision: number) {
    const granted =
      Platform.OS !== 'android' ||
      (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)) ===
        PermissionsAndroid.RESULTS.GRANTED;
    if (!this.active || revision !== this.revision) throw new Error('camera_retired');
    if (!granted) {
      this.error = 'Permití la cámara en Ajustes de Android y volvé a intentar.';
      throw new Error('camera_denied');
    }
    const stream = await this.rtc!.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: 640, height: 480, frameRate: 24 },
    });
    this.local = stream;
    return {
      getTracks: () => stream.getTracks(),
      onEnded: (listener: () => void) => {
        const track = stream.getVideoTracks()[0] as unknown as TrackEvents;
        track.addEventListener('ended', listener);
        return () => track.removeEventListener('ended', listener);
      },
      release: () => {
        if (this.local === stream) this.local = undefined;
        stream.release();
      },
    };
  }

  /** Reserve once on the offerer; the answerer adopts its remote SDP later.
   * No capture occurs here. A bounded pair of early video events covers native
   * ontrack delivery during setRemoteDescription, before its promise resolves.
   */
  addPeer(id: string, connection: RTCPeerConnection, offerer: boolean): void {
    const peer: VideoPeer = {
      connection,
      slots: offerer ? reserveVoiceVideoSlots(connection) : undefined,
      state: VOICE_VIDEO_OFF,
      usable: true,
      ready: false,
      tracks: new Map(),
      publications: Promise.resolve(),
    };
    this.peers.set(id, peer);
    connection.ondatachannel = (event: unknown) =>
      this.acceptChannel(id, peer, (event as { channel: StateChannel }).channel);
    if (offerer)
      this.acceptChannel(
        id,
        peer,
        connection.createDataChannel(VOICE_VIDEO_STATE_CHANNEL, { ordered: true }),
      );
  }

  /** The answerer adopts MIDs before creating its answer, but native senders
   * cannot publish until that answer is applied. The room calls again with
   * answerer=false after setLocalDescription; offerers finish after the answer.
   */
  async negotiated(id: string, answerer: boolean): Promise<void> {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.slots = answerer
      ? prepareVoiceVideoAnswer(peer.connection)
      : negotiatedVoiceVideoSlots(peer.connection);
    peer.ready = !answerer;
    this.syncRemote(peer);
    if (!answerer) await this.attach(id, peer);
    if (this.current(id, peer)) this.onChange();
  }

  receiveTrack(
    id: string,
    track: MediaStreamTrack,
    transceiver?: RTCRtpTransceiver,
  ): void {
    const peer = this.peers.get(id);
    if (!peer || track.kind !== 'video' || !transceiver) return;
    if (!peer.tracks.has(transceiver) && peer.tracks.size >= 2) return;
    peer.tracks.set(transceiver, track);
    this.syncRemote(peer);
    this.onChange();
  }

  /** Native containers must contain video only. Releasing a remote view uses
   * release(false): the default also releases tracks owned by the peer, which
   * would prevent later reuse. The peer itself owns receiver teardown.
   */
  private syncRemote(peer: VideoPeer): void {
    if (!peer.slots || !this.rtc) return;
    const track = [...peer.tracks].find(
      ([lane]) => voiceVideoKindForMid(peer.slots!, lane.mid) === 'camera',
    )?.[1];
    if (!track || track === peer.track) return;
    peer.unbind?.();
    peer.stream?.release(false);
    peer.track = track;
    peer.stream = new this.rtc.MediaStream([track]);
    const events = track as unknown as TrackEvents;
    const changed = () => {
      if (this.active && [...this.peers.values()].includes(peer)) this.onChange();
    };
    for (const name of ['ended', 'mute', 'unmute'] as const)
      events.addEventListener(name, changed);
    peer.unbind = () => {
      for (const name of ['ended', 'mute', 'unmute'] as const)
        events.removeEventListener(name, changed);
    };
  }

  /** Supply the lazily loaded module at explicit join, including receive-only calls. */
  prepare(rtc: NativeRtc): void {
    this.rtc = rtc;
  }

  private current(id: string, peer: VideoPeer): boolean {
    return this.active && this.peers.get(id) === peer;
  }

  private acceptChannel(id: string, peer: VideoPeer, channel: StateChannel): void {
    if (!this.current(id, peer) || peer.channel || !isVoiceVideoStateChannel(channel)) {
      channel.close();
      return;
    }
    peer.channel = channel;
    channel.onopen = () => {
      if (!this.current(id, peer) || !peer.usable) return;
      this.sendState(id, peer);
      void this.attach(id, peer);
    };
    channel.onmessage = (event: unknown) => {
      if (!this.current(id, peer) || !peer.usable) return;
      const state = parseVoiceVideoState((event as { data: unknown }).data);
      peer.state = state ?? VOICE_VIDEO_OFF;
      if (!state) this.loseChannel(id, peer);
      this.onChange();
    };
    channel.onclose = channel.onerror = () => this.loseChannel(id, peer);
    if (channel.readyState === 'open') channel.onopen();
  }

  /** Native close returns before readyState changes. Retire usability first so
   * no queued sender write or congestion callback can continue publishing video.
   * Audio and the peer connection remain independent of this display channel.
   */
  private loseChannel(id: string, peer: VideoPeer): void {
    if (!this.current(id, peer) || !peer.usable) return;
    peer.usable = false;
    peer.state = VOICE_VIDEO_OFF;
    const channel = peer.channel;
    if (channel) {
      channel.onclose = channel.onerror = channel.onopen = channel.onmessage = null;
      channel.close();
    }
    this.error = 'El video no está disponible. Volvé a entrar para usar la cámara.';
    this.revision += 1;
    this.camera.stop();
    this.onChange();
  }

  private sendState(id: string, peer: VideoPeer): void {
    const channel = peer.channel;
    if (!peer.usable || !channel || channel.readyState !== 'open') return;
    try {
      if (channel.bufferedAmount > 1024) throw new Error('video_state_congested');
      channel.send(
        JSON.stringify({ camera: this.camera.snapshot.status === 'on', screen: false }),
      );
    } catch {
      this.loseChannel(id, peer);
    }
  }

  /** Serialize writes per sender, including new-peer attachment. Read the
   * current source inside the queue so an old attach/detach cannot overwrite a
   * newer camera. A stopped track cannot send frames while native work finishes.
   */
  private async replace(
    id: string,
    peer: VideoPeer,
    track: MediaStreamTrack | null,
  ): Promise<void> {
    const work = peer.publications.then(async () => {
      if (!this.current(id, peer) || (track && this.camera.snapshot.track !== track))
        return;
      if (
        !peer.slots ||
        (track &&
          (!peer.ready ||
            !peer.usable ||
            peer.channel?.readyState !== 'open' ||
            !['sendrecv', 'sendonly'].includes(peer.slots.camera.currentDirection ?? '')))
      )
        return;
      try {
        await replaceVoiceVideoTrack(peer.slots.camera, track);
      } catch (error) {
        if (this.current(id, peer)) throw error;
      }
    });
    peer.publications = work.catch(() => undefined);
    await work;
  }

  private async publish(track: MediaStreamTrack | null): Promise<void> {
    const results = await Promise.allSettled(
      [...this.peers].map(([id, peer]) => this.replace(id, peer, track)),
    );
    if (results.some(result => result.status === 'rejected'))
      throw new Error('camera_publication_failed');
  }

  private async attach(id: string, peer: VideoPeer): Promise<void> {
    const track = this.camera.snapshot.track;
    if (!track || !peer.usable || !peer.slots || peer.channel?.readyState !== 'open')
      return;
    try {
      await this.replace(id, peer, track);
    } catch {
      if (!this.current(id, peer)) return;
      this.error = 'No pudimos enviar el video. El audio sigue conectado.';
      this.revision += 1;
      this.camera.stop();
    }
  }

  /** Shared releases failed capture; enqueue one detach for copies already
   * attached to other peers. Do not retry a failing native detach indefinitely.
   * Absolute off state goes out before any asynchronous sender cleanup finishes.
   */
  private changed(): void {
    if (!this.active) return;
    const snapshot = this.camera.snapshot;
    if (snapshot.error) {
      this.error ??=
        snapshot.error === 'publish_failed'
          ? 'No pudimos enviar el video. El audio sigue conectado.'
          : 'No pudimos abrir la cámara. Revisá el permiso y reintentá.';
      if (!this.recovering) {
        this.recovering = true;
        this.camera.stop();
      }
    }
    for (const [id, peer] of this.peers) this.sendState(id, peer);
    this.onChange();
  }

  removePeer(id: string): void {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    peer?.unbind?.();
    peer?.stream?.release(false);
    if (peer?.channel) {
      peer.channel.onclose =
        peer.channel.onerror =
        peer.channel.onopen =
        peer.channel.onmessage =
          null;
      peer.channel.close();
    }
  }

  close(): void {
    this.active = false;
    this.revision += 1;
    this.camera.close();
    for (const id of this.peers.keys()) this.removePeer(id);
  }
}
