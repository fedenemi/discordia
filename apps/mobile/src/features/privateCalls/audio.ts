import { PermissionsAndroid, Platform } from 'react-native';
import type { CallAudioFactory, CallAudioDevice } from '@discordia/shared';
import type {
  MediaStream,
  MediaStreamTrack,
  RTCPeerConnection,
} from 'react-native-webrtc';
type NativeRtc = typeof import('react-native-webrtc');
type Events = Parameters<CallAudioFactory>[0];

/** Import native voice only after explicit participation. Cancellation during
 * a permission dialog prevents capture; late capture is stopped and released.
 * Native WebRTC plays audio without an audio element or a video view.
 */
export const mobileCallAudio: CallAudioFactory = async events => {
  const rtc = await import('react-native-webrtc');
  if (events.signal.aborted) throw new Error('Call cancelled');
  if (Platform.OS === 'android') {
    const permission = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    );
    if (permission !== PermissionsAndroid.RESULTS.GRANTED)
      throw new Error('Microphone denied');
  }
  if (events.signal.aborted) throw new Error('Call cancelled');
  const stream = await rtc.mediaDevices.getUserMedia({ audio: true, video: false });
  try {
    if (events.signal.aborted) throw new Error('Call cancelled');
    return attachAudio(rtc, stream, events);
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    stream.release();
    throw error;
  }
};

/** Close callbacks before native resources so cleanup cannot report a new
 * failure. Remote tracks are receiver-owned; no native preview is needed.
 */
function attachAudio(
  rtc: NativeRtc,
  stream: MediaStream,
  events: Events,
): CallAudioDevice {
  const peer = new rtc.RTCPeerConnection({ iceServers: [] });
  const received = new Set<MediaStreamTrack>();
  const close = () => {
    peer.ontrack = peer.onicecandidate = peer.onconnectionstatechange = null;
    for (const track of [...stream.getTracks(), ...received]) {
      track.onended = null;
      track.stop();
    }
    peer.close();
  };
  try {
    stream.getAudioTracks().forEach(track => {
      peer.addTrack(track, stream);
      track.onended = events.failed;
    });
    bindPeer(peer, received, events);
    return {
      peer: {
        get remoteDescription() {
          return peer.remoteDescription;
        },
        get signalingState() {
          return peer.signalingState;
        },
        createOffer: () => peer.createOffer(),
        createAnswer: () => peer.createAnswer(),
        setLocalDescription: value => peer.setLocalDescription(value),
        setRemoteDescription: value =>
          peer.setRemoteDescription(new rtc.RTCSessionDescription(value)),
        addIceCandidate: value => peer.addIceCandidate(new rtc.RTCIceCandidate(value)),
      },
      mute: value =>
        stream.getAudioTracks().forEach(track => {
          track.enabled = !value;
        }),
      close() {
        close();
        stream.release();
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
function bindPeer(
  peer: RTCPeerConnection,
  received: Set<MediaStreamTrack>,
  events: Events,
) {
  peer.onicecandidate = (event: unknown) => {
    const { candidate } = event as {
      candidate?: {
        candidate: string;
        sdpMid: string | null;
        sdpMLineIndex: number | null;
      };
    };
    if (candidate)
      events.ice({
        type: 'ice',
        candidate: candidate.candidate,
        sdp_mid: candidate.sdpMid,
        sdp_mline_index: candidate.sdpMLineIndex,
      });
  };
  peer.ontrack = (event: unknown) => {
    const { track } = event as { track: MediaStreamTrack };
    if (events.signal.aborted) {
      track.stop();
      return;
    }
    if (track.kind === 'audio') received.add(track);
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') events.connected();
    if (['failed', 'closed', 'disconnected'].includes(peer.connectionState))
      events.failed();
  };
}
