import {
  PrivateCallVideo,
  VoiceRoomVideo,
  type CallAudioDevice,
  type CallAudioFactory,
  type CallVideoPeer,
  type VoiceRoomMedia,
  type VoiceRoomMediaFactory,
  type VoiceVideoCapture,
} from '@discordia/shared';
import { PermissionsAndroid } from 'react-native';
import {
  mediaDevices,
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
  type MediaStream,
  type MediaStreamTrack,
} from 'react-native-webrtc';

import { wireCallVideo, type WiredChannel, type WiredPeer } from './callVideoWiring';
import { dropAllVideoStreams, dropVideoStream } from './videoStreams';
import { resetCallSpeaker, setCallSpeaker } from './voiceVisibility';
import { audioLevel, ICE_SERVERS, iceSignal, statsReports } from './webrtcModel';

type Peer = CallAudioDevice['peer'];

/**
 * Ask for the microphone and capture it. Android shows its permission dialog
 * the first time; a refusal (or a device without a microphone) rejects, and
 * each caller decides what that means: a voice room is joined as a listener, a
 * private call cannot proceed.
 */
async function captureMicrophone(signal: AbortSignal): Promise<MediaStream> {
  const granted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  );
  if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Microphone permission denied');
  }
  const stream = await mediaDevices.getUserMedia({ audio: true, video: false });
  if (signal.aborted) {
    // The room or call ended while the dialog was open: release at once.
    stream.release(true);
    throw new Error('Capture cancelled');
  }
  return stream;
}

/** The shared negotiation surface over a native peer connection. */
function adaptPeer(connection: RTCPeerConnection): Peer {
  return {
    get remoteDescription() {
      return connection.remoteDescription;
    },
    get signalingState() {
      return connection.signalingState;
    },
    createOffer: () => connection.createOffer({}),
    createAnswer: () => connection.createAnswer(),
    setLocalDescription: description =>
      connection.setLocalDescription(new RTCSessionDescription(description)),
    setRemoteDescription: description =>
      connection.setRemoteDescription(new RTCSessionDescription(description)),
    async addIceCandidate(candidate) {
      // An empty candidate only marks the end of the remote's gathering.
      if (!candidate.candidate) return;
      await connection.addIceCandidate(new RTCIceCandidate(candidate));
    },
  };
}

type PeerEvent = Readonly<{
  candidate?: Parameters<typeof iceSignal>[0];
}>;

/**
 * Subscribe to a peer event. The library's own event typings do not resolve in
 * this workspace, so the one field read from an event is declared here.
 */
function listen(
  connection: RTCPeerConnection,
  type: 'icecandidate' | 'connectionstatechange' | 'track',
  listener: (event: PeerEvent) => void,
): void {
  const target = connection as unknown as {
    addEventListener(type: string, listener: (event: PeerEvent) => void): void;
  };
  target.addEventListener(type, listener);
}

type PeerEvents = Readonly<{
  ice(signal: ReturnType<typeof iceSignal>): void;
  connected?(): void;
  failed(): void;
}>;

/** A peer connection that already sends the captured microphone. */
function openPeer(stream: MediaStream, events: PeerEvents): RTCPeerConnection {
  const connection = new RTCPeerConnection({ iceServers: [...ICE_SERVERS] });
  stream.getAudioTracks().forEach(track => connection.addTrack(track, stream));
  listen(connection, 'icecandidate', event => events.ice(iceSignal(event.candidate)));
  listen(connection, 'connectionstatechange', () => {
    if (connection.connectionState === 'connected') events.connected?.();
    if (connection.connectionState === 'failed') events.failed();
  });
  return connection;
}

/** Peers of the room currently joined, for the speaking indicator. */
const roomPeers = new Map<string, RTCPeerConnection>();

/**
 * Current audio levels (0..1) by participant id, with the local microphone
 * under `self`. A level is read from the peer's statistics; a participant with
 * no connection or no reading is absent, which the UI shows as not speaking.
 */
export async function readVoiceLevels(): Promise<Map<string, number>> {
  const levels = new Map<string, number>();
  let own: number | undefined;
  for (const [participantId, connection] of roomPeers) {
    try {
      const reports = statsReports(await connection.getStats());
      const remote = audioLevel(reports, 'inbound-rtp');
      if (remote !== undefined) levels.set(participantId, remote);
      own ??= audioLevel(reports, 'media-source');
    } catch {
      // A closing peer has no statistics; it simply reports nothing.
    }
  }
  if (own !== undefined) levels.set('self', own);
  return levels;
}

/** Only received audio is silenced by deafening; video keeps showing. */
function setPlayback(connection: RTCPeerConnection, enabled: boolean): void {
  connection.getReceivers().forEach(receiver => {
    if (receiver.track?.kind === 'audio') receiver.track.enabled = enabled;
  });
}

/** Wrappers of a peer's received video go before the peer disposes the tracks. */
function dropReceivedVideo(connection: RTCPeerConnection): void {
  connection.getReceivers().forEach(receiver => {
    if (receiver.track?.kind === 'video') dropVideoStream(receiver.track);
  });
}

type RoomState = {
  stream: MediaStream;
  peers: Map<string, RTCPeerConnection>;
  video: VoiceRoomVideo<MediaStreamTrack>;
  deafened: boolean;
};

/**
 * One participant's connection: the microphone, plus this peer's share of the
 * room video, which the shared owner drives through the same wiring a private
 * call uses.
 */
function createRoomPeer(
  room: RoomState,
  participantId: string,
  events: Parameters<VoiceRoomMedia['createPeer']>[1],
): ReturnType<VoiceRoomMedia['createPeer']> {
  let onConnected = () => undefined as void;
  const connection = openPeer(room.stream, { ...events, connected: () => onConnected() });
  const video = room.video.addPeer(
    participantId,
    connection as unknown as CallVideoPeer<MediaStreamTrack>,
  );
  onConnected = () => video.connected();
  const prepare = wireCallVideo(
    video,
    connection as unknown as WiredPeer<MediaStreamTrack, WiredChannel>,
  );
  listen(connection, 'track', () => setPlayback(connection, !room.deafened));
  room.peers.set(participantId, connection);
  roomPeers.set(participantId, connection);
  return {
    peer: adaptPeer(connection),
    prepare,
    answering: () => video.answering(),
    close() {
      room.peers.delete(participantId);
      if (roomPeers.get(participantId) === connection) roomPeers.delete(participantId);
      video.close();
      dropReceivedVideo(connection);
      connection.close();
    },
  };
}

/**
 * Microphone and peers for one voice room. Remote audio plays as soon as a
 * peer connects (the native engine renders it), so deafening disables the
 * received tracks rather than a player. Closing releases every peer and the
 * captures, which also turns off Android's microphone and camera indicators.
 */
export const createVoiceRoomMedia: VoiceRoomMediaFactory = async signal => {
  const room: RoomState = {
    stream: await captureMicrophone(signal),
    peers: new Map(),
    video: new VoiceRoomVideo<MediaStreamTrack>({
      camera: captureCamera,
      screen: captureScreen,
    }),
    deafened: false,
  };
  return {
    tracks: () => room.stream.getAudioTracks(),
    createPeer: (participantId, events) => createRoomPeer(room, participantId, events),
    video: room.video,
    setDeafened(value) {
      room.deafened = value;
      room.peers.forEach(connection => setPlayback(connection, !value));
    },
    close() {
      // Wrappers first, then the captures, then the peers that carried them.
      dropAllVideoStreams();
      room.video.close();
      room.peers.forEach((connection, id) => {
        if (roomPeers.get(id) === connection) roomPeers.delete(id);
        connection.close();
      });
      room.peers.clear();
      room.stream.release(true);
    },
  };
};

/**
 * Ask for the camera and capture the front one. Nothing is requested until the
 * user turns the camera on in a call or a voice room. A refusal rejects, which the shared
 * source reports as a capture failure and the call screen explains; audio is
 * never affected. The capture is video only, so releasing it cannot touch the
 * call's microphone stream.
 */
async function captureCamera(): Promise<VoiceVideoCapture<MediaStreamTrack>> {
  const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
  if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Camera permission denied');
  }
  const stream = await mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user' },
  });
  return videoCapture(stream);
}

/**
 * Capture this device's screen. Android shows its own consent dialog every
 * time and the library runs the media projection service the capture needs;
 * cancelling the dialog rejects, which the call screen reports like a refused
 * camera. Screen audio is not captured: the call already sends the microphone.
 */
async function captureScreen(): Promise<VoiceVideoCapture<MediaStreamTrack>> {
  // No constraints: Android offers the whole screen or one app by itself.
  type Options = Parameters<typeof mediaDevices.getDisplayMedia>[0];
  return videoCapture(await mediaDevices.getDisplayMedia({} as Options));
}

/** One captured video stream in the shape the shared video source drives. */
function videoCapture(stream: MediaStream): VoiceVideoCapture<MediaStreamTrack> {
  return {
    getTracks: () => stream.getTracks(),
    onEnded(listener) {
      // The system can take the source away: another app claims the camera,
      // or the user stops the projection from Android's own indicator.
      const [track] = stream.getVideoTracks();
      const target = track as unknown as {
        addEventListener(type: 'ended', listener: () => void): void;
        removeEventListener(type: 'ended', listener: () => void): void;
      };
      target?.addEventListener('ended', listener);
      return () => target?.removeEventListener('ended', listener);
    },
    // Shared has already stopped the track; this frees the native container.
    // The view's wrapper goes first: it must not outlive the track it shows.
    release() {
      stream.getTracks().forEach(dropVideoStream);
      stream.release(true);
    },
  };
}

/**
 * Camera and screen for a call peer. The shared owner decides lanes, state and
 * what is shown; this only says how each source is captured on Android.
 */
function attachCallVideo(connection: RTCPeerConnection) {
  const video = new PrivateCallVideo<MediaStreamTrack>(
    connection as unknown as CallVideoPeer<MediaStreamTrack>,
    { camera: captureCamera, screen: captureScreen },
  );
  const prepare = wireCallVideo(
    video,
    connection as unknown as WiredPeer<MediaStreamTrack, WiredChannel>,
  );
  return { video, prepare };
}

/** Lease of the private call that currently owns the audio route. */
let callLease: string | undefined;
let nextLease = 0;

/**
 * Switch the current private call between loudspeaker and earpiece. Resolves
 * to whether the loudspeaker is active; `false` with no call in progress or
 * when the native route is unavailable.
 */
export function setPrivateCallSpeaker(enabled: boolean): Promise<boolean> {
  return callLease ? setCallSpeaker(callLease, enabled) : Promise.resolve(false);
}

/**
 * Microphone and the single peer of a private call. The call starts on the
 * earpiece, like a phone call; the route is restored when the call closes.
 * Video lanes are reserved with the call but stay empty until the user turns
 * the camera on, so an audio call never opens the camera.
 */
export const createCallAudio: CallAudioFactory = async events => {
  const stream = await captureMicrophone(events.signal);
  let onConnected = () => undefined as void;
  const connection = openPeer(stream, {
    ice: events.ice,
    failed: events.failed,
    connected() {
      // Availability is read from what was negotiated, before the UI hears.
      onConnected();
      events.connected();
    },
  });
  const { video, prepare } = attachCallVideo(connection);
  onConnected = () => video.connected();
  const lease = `call-${++nextLease}`;
  callLease = lease;
  void setCallSpeaker(lease, false);
  return {
    peer: adaptPeer(connection),
    video,
    prepare,
    answering: () => video.answering(),
    mute(value) {
      stream.getAudioTracks().forEach(track => {
        track.enabled = !value;
      });
    },
    close() {
      // Wrappers of remote video go before the peer disposes their tracks.
      dropAllVideoStreams();
      // Stop the camera before the peer goes away so its indicator turns off.
      video.close();
      connection.close();
      stream.release(true);
      if (callLease === lease) callLease = undefined;
      void resetCallSpeaker(lease);
    },
  };
};
