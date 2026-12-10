import {
  PrivateCallVideo,
  VOICE_VIDEO_STATE_CHANNEL,
  VoiceRoomVideo,
  parseIceServers,
  type CallAudioFactory,
  type CallVideoCaptures,
  type VoiceVideoCapture,
  type VoicePeerDevice,
  type VoiceRoomMedia,
  type VoiceRoomMediaFactory,
  type VoiceSignal,
  type VoiceVideoWiring,
} from '@discordia/shared';

/**
 * Public STUN unless the build sets `VITE_ICE_SERVERS` (which is how a TURN
 * relay is added). With STUN alone peers connect directly, so two users behind
 * strict NATs may fail to connect.
 */
const RTC_CONFIG: RTCConfiguration = {
  iceServers: parseIceServers(import.meta.env.VITE_ICE_SERVERS).map(
    (server) => ({
      ...server,
      urls: typeof server.urls === 'string' ? server.urls : [...server.urls],
    }),
  ),
};

/** Key under which the local microphone's level is published. */
export const SELF_LEVEL = 'self';

const meters = new Map<string, () => number | undefined>();

/**
 * Current input level (0–1) for a participant of the joined room, or
 * `undefined` when there is no audio to measure. The UI samples this to draw
 * the speaking ring; it is a display aid, not a signal of permission to talk.
 */
export function readVoiceLevel(key: string): number | undefined {
  return meters.get(key)?.();
}

function toSignal(candidate: RTCIceCandidate): VoiceSignal {
  return {
    type: 'ice',
    candidate: candidate.candidate,
    sdp_mid: candidate.sdpMid,
    sdp_mline_index: candidate.sdpMLineIndex,
  };
}

/** Measure a stream's loudness; returns the reader and its cleanup. */
function meter(context: AudioContext | undefined, stream: MediaStream) {
  if (!context) return { read: () => undefined, stop: () => undefined };
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  return {
    read: () => {
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const sample of samples)
        peak = Math.max(peak, Math.abs(sample - 128));
      return peak / 128;
    },
    stop: () => source.disconnect(),
  };
}

function createAudioContext(): AudioContext | undefined {
  try {
    return new AudioContext();
  } catch {
    // Without Web Audio the room still works; only the speaking ring is lost.
    return undefined;
  }
}

type Playback = { element: HTMLAudioElement; stop: () => void };

type RoomState = {
  stream: MediaStream;
  context: AudioContext | undefined;
  playback: Map<string, Playback>;
  peers: Set<RTCPeerConnection>;
  deafened: boolean;
  video: VoiceRoomVideo<MediaStreamTrack>;
};

/** Play a remote participant's audio and publish its level. */
function attachRemote(room: RoomState, id: string, stream: MediaStream) {
  room.playback.get(id)?.stop();
  const element = new Audio();
  element.srcObject = stream;
  element.muted = room.deafened;
  void element.play().catch(() => undefined);
  const level = meter(room.context, stream);
  meters.set(id, level.read);
  room.playback.set(id, {
    element,
    stop: () => {
      level.stop();
      meters.delete(id);
      element.srcObject = null;
    },
  });
}

function videoCapture(
  stream: MediaStream,
): VoiceVideoCapture<MediaStreamTrack> {
  return {
    getTracks: () => stream.getTracks(),
    // Fires when the device is lost or the browser's own "stop sharing" is used.
    onEnded(listener) {
      const [track] = stream.getVideoTracks();
      track?.addEventListener('ended', listener);
      return () => track?.removeEventListener('ended', listener);
    },
    release: () => undefined,
  };
}

/** Sources this browser can capture; a missing API hides that control. */
function callVideoCaptures(): CallVideoCaptures<MediaStreamTrack> {
  const devices = navigator.mediaDevices;
  return {
    camera: async () =>
      videoCapture(await devices.getUserMedia({ video: true })),
    ...(typeof devices.getDisplayMedia === 'function'
      ? {
          screen: async () =>
            videoCapture(
              await devices.getDisplayMedia({ video: true, audio: false }),
            ),
        }
      : {}),
  };
}

/**
 * Forward a peer's video state channel to its shared owner, which decides
 * lanes, state and publication. Returns the step to run before an offer: the
 * offerer opens the state channel then, so the channel is part of the first
 * negotiation. Used alike by a private call and by each peer of a voice room.
 */
function wireVideoState(
  peer: RTCPeerConnection,
  video: VoiceVideoWiring<MediaStreamTrack>,
) {
  const adopt = (channel: RTCDataChannel) => {
    if (!video.attachChannel(channel)) {
      channel.close();
      return;
    }
    channel.onopen = () => video.channelOpen();
    channel.onmessage = (event) => video.channelMessage(event.data);
  };
  peer.ondatachannel = ({ channel }) => adopt(channel);
  return (offerer: boolean) => {
    video.prepare(offerer);
    if (offerer)
      adopt(
        peer.createDataChannel(VOICE_VIDEO_STATE_CHANNEL, { ordered: true }),
      );
  };
}

function createRoomPeer(
  room: RoomState,
  id: string,
  events: Parameters<VoiceRoomMedia['createPeer']>[1],
): VoicePeerDevice {
  const peer = new RTCPeerConnection(RTC_CONFIG);
  room.peers.add(peer);
  room.stream.getTracks().forEach((track) => peer.addTrack(track, room.stream));
  const video = room.video.addPeer(id, peer);
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) events.ice(toSignal(candidate));
  };
  peer.ontrack = ({ track, streams, transceiver }) => {
    if (track.kind === 'video') video.remoteTrack(transceiver.mid, track);
    else if (streams[0]) attachRemote(room, id, streams[0]);
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') video.connected();
    if (peer.connectionState === 'failed') events.failed();
  };
  return {
    peer,
    prepare: wireVideoState(peer, video),
    answering: () => video.answering(),
    close: () => {
      video.close();
      room.peers.delete(peer);
      room.playback.get(id)?.stop();
      room.playback.delete(id);
      peer.close();
    },
  };
}

/**
 * Capture the microphone for a voice room. The promise rejects when capture is
 * refused or impossible, and the shared session then joins as a listener. If
 * the room ends while the permission prompt is open, the late stream is
 * stopped at once so the microphone never stays on without a room.
 */
export const createVoiceRoomMedia: VoiceRoomMediaFactory = async (signal) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (signal.aborted) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('Voice room ended during capture');
  }
  const context = createAudioContext();
  const room: RoomState = {
    stream,
    context,
    playback: new Map(),
    peers: new Set(),
    deafened: false,
    video: new VoiceRoomVideo<MediaStreamTrack>(callVideoCaptures()),
  };
  const own = meter(context, stream);
  meters.set(SELF_LEVEL, own.read);
  return {
    tracks: () => stream.getAudioTracks(),
    createPeer: (id, events) => createRoomPeer(room, id, events),
    video: room.video,
    setDeafened(deafened) {
      room.deafened = deafened;
      room.playback.forEach(({ element }) => {
        element.muted = deafened;
      });
    },
    close() {
      own.stop();
      meters.delete(SELF_LEVEL);
      // Captures stop before the peers that carry them are closed.
      room.video.close();
      room.playback.forEach((entry) => entry.stop());
      room.playback.clear();
      room.peers.forEach((peer) => peer.close());
      room.peers.clear();
      stream.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => undefined);
    },
  };
};

/**
 * One peer connection with the captured microphone for a private call. The
 * shared call audio owner drives negotiation; this adapter reports candidates
 * and connection state, and releases the microphone when the call closes.
 * Video lanes are reserved but stay empty until the user turns a source on.
 */
export const createCallAudio: CallAudioFactory = async (events) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (events.signal.aborted) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('Call ended during capture');
  }
  const peer = new RTCPeerConnection(RTC_CONFIG);
  const remote = new Audio();
  stream.getTracks().forEach((track) => peer.addTrack(track, stream));
  const video = new PrivateCallVideo<MediaStreamTrack>(
    peer,
    callVideoCaptures(),
  );
  const prepare = wireVideoState(peer, video);
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) events.ice(toSignal(candidate));
  };
  peer.ontrack = ({ track, streams, transceiver }) => {
    if (track.kind === 'video') {
      video.remoteTrack(transceiver.mid, track);
      return;
    }
    remote.srcObject = streams[0] ?? new MediaStream([track]);
    void remote.play().catch(() => undefined);
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') {
      video.connected();
      events.connected();
    }
    if (peer.connectionState === 'failed') events.failed();
  };
  return {
    peer,
    video,
    prepare,
    answering: () => video.answering(),
    mute(value) {
      stream.getAudioTracks().forEach((track) => {
        track.enabled = !value;
      });
    },
    close() {
      video.close();
      remote.srcObject = null;
      peer.close();
      stream.getTracks().forEach((track) => track.stop());
    },
  };
};
