/** Native camera, screen and peer video resources for one voice attempt.
 * Shared owns capture races and source independence. This adapter owns Android
 * permission, native stream containers, negotiated peer lanes and display state.
 * It never replaces audio or treats a video error as a failed voice call.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import type { NativeVoiceVisibility } from './nativeVoiceVisibility';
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
  type VoiceVideoKind,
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
type ReceivedVideo = {
  stream?: MediaStream;
  track?: MediaStreamTrack;
  unbind?: () => void;
};
type VideoPeer = {
  connection: RTCPeerConnection;
  slots?: VoiceVideoSlots<RTCRtpTransceiver>;
  channel?: StateChannel;
  state: VoiceVideoState;
  usable: boolean;
  ready: boolean;
  tracks: Map<RTCRtpTransceiver, MediaStreamTrack>;
  received: Record<VoiceVideoKind, ReceivedVideo>;
  publications: Promise<unknown>;
};

export type MobileVideoSnapshot = Readonly<{
  camera: VoiceVideoSnapshot<MediaStreamTrack>;
  screen: VoiceVideoSnapshot<MediaStreamTrack>;
  localScreenUrl?: string;
  remoteScreenUrls: ReadonlyMap<string, string>;
  screenError?: string;
  localCameraUrl?: string;
  remoteCameraUrls: ReadonlyMap<string, string>;
  error?: string;
}>;

let captureSequence = 0;

/** Each participant owns its native views; the login identity never labels media.
 * Peer callbacks are fenced by identity and local capture by Shared's revision.
 * A new peer receives the current source only after negotiation and a usable
 * state channel. Camera-off stops capture immediately, before asynchronous detach.
 */
export class MobileVoiceVideo {
  private readonly peers = new Map<string, VideoPeer>();
  private readonly camera: VoiceVideoSource<MediaStreamTrack>;
  private readonly screen: VoiceVideoSource<MediaStreamTrack>;
  private native?: NativeVoiceVisibility;
  private screenLease?: string;
  private screenAudioReady: Promise<void> = Promise.resolve();
  private screenError?: string;
  private withMicrophone = false;
  private rtc?: NativeRtc;
  private local: Partial<Record<VoiceVideoKind, MediaStream>> = {};
  private active = true;
  private revisions = { camera: 0, screen: 0 };
  private readonly captureId = ++captureSequence;
  private error?: string;
  private recovering = { camera: false, screen: false };

  constructor(private readonly onChange: () => void) {
    this.camera = new VoiceVideoSource(
      track => this.publish('camera', track),
      () => this.changed('camera'),
    );
    this.screen = new VoiceVideoSource(
      track => this.publish('screen', track),
      () => this.changed('screen'),
    );
  }

  get snapshot(): MobileVideoSnapshot {
    return {
      camera: this.camera.snapshot,
      screen: this.screen.snapshot,
      localCameraUrl:
        this.camera.snapshot.status === 'on' ? this.local.camera?.toURL() : undefined,
      localScreenUrl:
        this.screen.snapshot.status === 'on' ? this.local.screen?.toURL() : undefined,
      remoteCameraUrls: this.remoteUrls('camera'),
      remoteScreenUrls: this.remoteUrls('screen'),
      error: this.error,
      screenError: this.screenError,
    };
  }

  private remoteUrls(kind: VoiceVideoKind): Map<string, string> {
    const urls = new Map<string, string>();
    for (const [id, peer] of this.peers) {
      const { track, stream } = peer.received[kind];
      if (
        peer.usable &&
        peer.state[kind] &&
        track?.readyState === 'live' &&
        !track.muted &&
        stream
      )
        urls.set(id, stream.toURL());
    }
    return urls;
  }

  /** Background permission belongs to this capture, never to a login session. */
  get keepsCallAlive(): boolean {
    return !!this.screenLease && this.screen.snapshot.status === 'on';
  }

  /** Recording permission has been granted for this call. Remember it even if
   * screen sharing starts while microphone acquisition is pending. Wait for an
   * initial service start before upgrading its lease; native starts cannot overlap.
   */
  async prepareMicrophone(): Promise<void> {
    this.withMicrophone = true;
    const lease = this.screenLease;
    if (!lease) return;
    this.screenAudioReady = this.screenAudioReady
      .then(async () => {
        if (this.screenLease === lease) await this.native!.startScreenAudio!(lease, true);
      })
      .catch(error => {
        if (this.screenLease === lease) throw error;
      });
    await this.screenAudioReady;
  }

  /** Background private calls must release camera without reopening the native
   * module. Screen and microphone keep their independent consented lease. */
  stopCamera(): void {
    this.setSource('camera', false);
  }

  setScreen(enabled: boolean, withMicrophone: boolean): void {
    this.withMicrophone ||= withMicrophone;
    this.setSource('screen', enabled);
  }

  /** Only the room's explicit admitted action calls this; microphone permission
   * and mute are independent. Stopping also fences an outstanding permission
   * dialog before it can open a device. Shared releases a late acquired stream.
   */
  setCamera(enabled: boolean, rtc: NativeRtc): void {
    this.rtc = rtc;
    this.setSource('camera', enabled);
  }

  private setSource(kind: VoiceVideoKind, enabled: boolean): void {
    if (!this.active) return;
    if (!enabled) {
      this.revisions[kind] += 1;
      this[kind].stop();
    } else if ([...this.peers.values()].some(peer => !peer.usable)) {
      this.error = 'El video no está disponible. Volvé a entrar para recuperarlo.';
      this.onChange();
    } else if (!this[kind].snapshot.pending && !this[kind].snapshot.track) {
      if (kind === 'camera') this.error = undefined;
      else this.screenError = undefined;
      this.recovering[kind] = false;
      const revision = ++this.revisions[kind];
      void this[kind].start(() => this.capture(kind, revision));
    }
  }

  private async capture(kind: VoiceVideoKind, revision: number) {
    const stream =
      kind === 'camera'
        ? await this.captureCamera(revision)
        : await this.captureScreen(revision);
    this.local[kind] = stream;
    return {
      getTracks: () => stream.getTracks(),
      onEnded: (listener: () => void) => {
        const track = stream.getVideoTracks()[0] as unknown as TrackEvents;
        track.addEventListener('ended', listener);
        return () => track.removeEventListener('ended', listener);
      },
      release: () => {
        if (this.local[kind] === stream) delete this.local[kind];
        stream.release();
      },
    };
  }

  private async captureCamera(revision: number): Promise<MediaStream> {
    const granted =
      Platform.OS !== 'android' ||
      (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)) ===
        PermissionsAndroid.RESULTS.GRANTED;
    if (!this.active || revision !== this.revisions.camera)
      throw new Error('camera_retired');
    if (!granted) {
      this.error = 'Permití la cámara en Ajustes de Android y volvé a intentar.';
      throw new Error('camera_denied');
    }
    return this.rtc!.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: 640, height: 480, frameRate: 24 },
    });
  }

  /** Start foreground audio while the activity is visible, before Android's
   * consent dialog. A lease fences late cleanup from a later call's service.
   * Full-display capture avoids leaving voice for Android's app-selection task;
   * no system audio is captured. Shared releases any result after cancellation.
   */
  private async captureScreen(revision: number): Promise<MediaStream> {
    if (!this.native?.startScreenAudio || !this.native.stopScreenAudio)
      throw new Error('screen_requires_rebuilt_apk');
    const lease = `${this.captureId}:${revision}`;
    this.screenLease = lease;
    try {
      this.screenAudioReady = this.native.startScreenAudio(lease, this.withMicrophone);
      await this.screenAudioReady;
      // A microphone request may have queued an upgrade during initial startup.
      // Finish it while visible, before opening Android's consent activity.
      await this.screenAudioReady;
      if (!this.active || revision !== this.revisions.screen)
        throw new Error('screen_retired');
      return await this.rtc!.mediaDevices.getDisplayMedia({
        android: { createConfigForDefaultDisplay: true },
      });
    } catch (error) {
      this.native.stopScreenAudio(lease);
      if (this.screenLease === lease) this.screenLease = undefined;
      throw error;
    }
  }

  private stopScreenAudio(): void {
    if (this.screenLease) this.native?.stopScreenAudio?.(this.screenLease);
    this.screenLease = undefined;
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
      received: { camera: {}, screen: {} },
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
    for (const kind of ['camera', 'screen'] as const) this.syncSource(peer, kind);
  }

  private syncSource(peer: VideoPeer, kind: VoiceVideoKind): void {
    const received = peer.received[kind];
    const track = [...peer.tracks].find(
      ([lane]) => voiceVideoKindForMid(peer.slots!, lane.mid) === kind,
    )?.[1];
    if (!track || track === received.track) return;
    received.unbind?.();
    received.stream?.release(false);
    received.track = track;
    received.stream = new this.rtc!.MediaStream([track]);
    const events = track as unknown as TrackEvents;
    const changed = () => {
      if (this.active && [...this.peers.values()].includes(peer)) this.onChange();
    };
    for (const name of ['ended', 'mute', 'unmute'] as const)
      events.addEventListener(name, changed);
    received.unbind = () => {
      for (const name of ['ended', 'mute', 'unmute'] as const)
        events.removeEventListener(name, changed);
    };
  }

  /** Supply the lazily loaded module at explicit join, including receive-only calls. */
  prepare(rtc: NativeRtc, native?: NativeVoiceVisibility): void {
    this.rtc = rtc;
    this.native = native;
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
    this.setSource('camera', false);
    this.setSource('screen', false);
    this.onChange();
  }

  private sendState(id: string, peer: VideoPeer): void {
    const channel = peer.channel;
    if (!peer.usable || !channel || channel.readyState !== 'open') return;
    try {
      if (channel.bufferedAmount > 1024) throw new Error('video_state_congested');
      channel.send(
        JSON.stringify({
          camera: this.camera.snapshot.status === 'on',
          screen: this.screen.snapshot.status === 'on',
        }),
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
    kind: VoiceVideoKind,
    track: MediaStreamTrack | null,
  ): Promise<void> {
    const work = peer.publications.then(async () => {
      if (!this.current(id, peer) || (track && this[kind].snapshot.track !== track))
        return;
      if (
        !peer.slots ||
        (track &&
          (!peer.ready ||
            !peer.usable ||
            peer.channel?.readyState !== 'open' ||
            !['sendrecv', 'sendonly'].includes(peer.slots[kind].currentDirection ?? '')))
      )
        return;
      try {
        await replaceVoiceVideoTrack(peer.slots[kind], track);
      } catch (error) {
        if (this.current(id, peer)) throw error;
      }
    });
    peer.publications = work.catch(() => undefined);
    await work;
  }

  private async publish(
    kind: VoiceVideoKind,
    track: MediaStreamTrack | null,
  ): Promise<void> {
    const results = await Promise.allSettled(
      [...this.peers].map(([id, peer]) => this.replace(id, peer, kind, track)),
    );
    if (results.some(result => result.status === 'rejected'))
      throw new Error('video_publication_failed');
  }

  private async attach(id: string, peer: VideoPeer): Promise<void> {
    for (const kind of ['camera', 'screen'] as const)
      await this.attachSource(id, peer, kind);
  }

  private async attachSource(
    id: string,
    peer: VideoPeer,
    kind: VoiceVideoKind,
  ): Promise<void> {
    const track = this[kind].snapshot.track;
    if (!track || !peer.usable || !peer.slots || peer.channel?.readyState !== 'open')
      return;
    try {
      await this.replace(id, peer, kind, track);
    } catch {
      // A delayed failure belongs to its capture, never a later restart.
      if (!this.current(id, peer) || this[kind].snapshot.track !== track) return;
      if (kind === 'camera')
        this.error = 'No pudimos enviar la cámara. El audio sigue conectado.';
      else this.screenError = 'No pudimos enviar la pantalla. El audio sigue conectado.';
      this.setSource(kind, false);
    }
  }

  /** Shared releases failed capture; enqueue one detach for copies already
   * attached to other peers. Do not retry a failing native detach indefinitely.
   * Absolute off state goes out before any asynchronous sender cleanup finishes.
   */
  private changed(kind: VoiceVideoKind): void {
    if (!this.active) return;
    const snapshot = this[kind].snapshot;
    if (kind === 'screen' && !['starting', 'on'].includes(snapshot.status))
      this.stopScreenAudio();
    if (snapshot.error) {
      const message =
        snapshot.error === 'publish_failed'
          ? 'No pudimos enviar el video. El audio sigue conectado.'
          : kind === 'camera'
            ? 'No pudimos abrir la cámara. Revisá el permiso y reintentá.'
            : 'No se inició la pantalla compartida. Revisá el consentimiento y usá una APK actualizada.';
      if (kind === 'camera') this.error ??= message;
      else this.screenError ??= message;
      if (!this.recovering[kind]) {
        this.recovering[kind] = true;
        this[kind].stop();
      }
    }
    for (const [id, peer] of this.peers) this.sendState(id, peer);
    this.onChange();
  }

  removePeer(id: string): void {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    for (const received of Object.values(peer?.received ?? {})) {
      received.unbind?.();
      received.stream?.release(false);
    }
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
    this.error = undefined;
    this.screenError = undefined;
    this.revisions.camera += 1;
    this.revisions.screen += 1;
    this.camera.close();
    this.screen.close();
    this.stopScreenAudio();
    for (const id of this.peers.keys()) this.removePeer(id);
  }
}
