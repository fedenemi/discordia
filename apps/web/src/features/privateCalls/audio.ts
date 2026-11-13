import type { CallAudioFactory, CallAudioDevice } from '@discordia/shared';
import { VoiceVideo } from '../voice/VoiceVideo';
import {
  reserveVoiceVideoSlots,
  prepareVoiceVideoAnswer,
  negotiatedVoiceVideoSlots,
} from '@discordia/shared';
type Events = Parameters<CallAudioFactory>[0];

/** Capture only after explicit start/accept and backend selection. A cancelled
 * permission prompt may complete late; stop that stream before creating a peer.
 */
export function webCallAudio(
  remote: (stream: MediaStream | null) => void,
  changed?: (video: VoiceVideo | null) => void,
): CallAudioFactory {
  return async (events) => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    });
    try {
      if (events.signal.aborted) throw new Error('Capture cancelled');
      return attachAudio(stream, events, remote, changed);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  };
}

/** Browser tracks/peer belong here; the React playback element only borrows
 * the remote stream. Cleanup detaches callbacks before stopping their sources.
 */
function attachAudio(
  stream: MediaStream,
  events: Events,
  remote: (stream: MediaStream | null) => void,
  changed?: (video: VoiceVideo | null) => void,
): CallAudioDevice {
  const peer = new RTCPeerConnection({ iceServers: [] });
  const video = changed
    ? new VoiceVideo(() => changed(video ?? null))
    : undefined;
  const received = new Set<MediaStreamTrack>();
  const close = () => {
    peer.ontrack = peer.onicecandidate = peer.onconnectionstatechange = null;
    for (const track of [...stream.getTracks(), ...received]) {
      track.onended = null;
      track.stop();
    }
    video?.close();
    changed?.(null);
    peer.close();
    remote(null);
  };
  try {
    stream.getAudioTracks().forEach((track) => {
      peer.addTrack(track, stream);
      track.onended = events.failed;
    });
    bindPeer(peer, received, events, remote);
    return {
      peer: video ? videoPeer(peer, video) : peer,
      prepare(offerer) {
        if (!video) return;
        video.addPeer('remote', peer, offerer);
        if (offerer) reserveVoiceVideoSlots(peer);
        changed?.(video);
      },
      close,
      mute: (value) =>
        stream.getAudioTracks().forEach((track) => {
          track.enabled = !value;
        }),
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** Adapt browser events without giving playback ownership of receiver tracks. */
function bindPeer(
  peer: RTCPeerConnection,
  received: Set<MediaStreamTrack>,
  events: Events,
  remote: (stream: MediaStream | null) => void,
) {
  peer.onicecandidate = ({ candidate }) => {
    if (candidate)
      events.ice({
        type: 'ice',
        candidate: candidate.candidate,
        sdp_mid: candidate.sdpMid,
        sdp_mline_index: candidate.sdpMLineIndex,
      });
  };
  peer.ontrack = ({ track, streams }) => {
    if (events.signal.aborted) {
      track.stop();
      return;
    }
    // The call-owned video adapter adopts video receivers after SDP settles.
    if (track.kind !== 'audio') return;
    received.add(track);
    remote(streams[0] ?? new MediaStream([track]));
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') events.connected();
    if (['failed', 'closed', 'disconnected'].includes(peer.connectionState))
      events.failed();
  };
}

/** Adapt SDP ordering to the existing independent video lanes. The answerer
 * adopts remote slots before answering; neither side renegotiates on toggles. */
function videoPeer(
  peer: RTCPeerConnection,
  video: VoiceVideo,
): CallAudioDevice['peer'] {
  return {
    get remoteDescription() {
      return peer.remoteDescription;
    },
    get signalingState() {
      return peer.signalingState;
    },
    createOffer: () => peer.createOffer(),
    createAnswer: () => peer.createAnswer(),
    async setRemoteDescription(value) {
      await peer.setRemoteDescription(value);
      if (value.type === 'offer') prepareVoiceVideoAnswer(peer);
      else video.negotiated('remote', negotiatedVoiceVideoSlots(peer));
    },
    async setLocalDescription(value) {
      await peer.setLocalDescription(value);
      if (value.type === 'answer')
        video.negotiated('remote', negotiatedVoiceVideoSlots(peer));
    },
    addIceCandidate: (value) =>
      peer.addIceCandidate({
        candidate: value.candidate,
        sdpMid: value.sdpMid,
        sdpMLineIndex: value.sdpMLineIndex,
      }),
  };
}
