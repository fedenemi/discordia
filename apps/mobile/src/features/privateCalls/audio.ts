import { PermissionsAndroid, Platform } from 'react-native';
import type { CallAudioFactory, CallAudioDevice } from '@discordia/shared';
import type {
  MediaStream,
  MediaStreamTrack,
  RTCPeerConnection,
} from 'react-native-webrtc';
import { MobileVoiceVideo } from '../voice/MobileVoiceVideo';
import { loadNativeVoiceVisibility } from '../voice/nativeVoiceVisibility';
type NativeRtc = typeof import('react-native-webrtc');
type Events = Parameters<CallAudioFactory>[0];

/** Import native voice only after explicit participation. Cancellation during
 * a permission dialog prevents capture; late capture is stopped and released.
 * Native WebRTC plays audio without an audio element or a video view.
 */
export const mobileCallAudio: CallAudioFactory = events => openAudio(events);

/** Each actual selected call gets its own controller; retired callbacks cannot
 * publish sources into the next call. Existing audio-only callers stay compatible. */
export function createMobileCallAudio(
  changed: (video: MobileVoiceVideo | null) => void,
): CallAudioFactory {
  return events => openAudio(events, changed);
}
async function openAudio(
  events: Events,
  changed?: (video: MobileVoiceVideo | null) => void,
): Promise<CallAudioDevice> {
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
    const native = changed ? await loadNativeVoiceVisibility() : null;
    if (events.signal.aborted) throw new Error('Call cancelled');
    return attachAudio(rtc, stream, events, changed, native ?? undefined);
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    stream.release();
    throw error;
  }
}

/** Close callbacks before native resources so cleanup cannot report a new
 * failure. Remote tracks are receiver-owned; no native preview is needed.
 */
function attachAudio(
  rtc: NativeRtc,
  stream: MediaStream,
  events: Events,
  changed?: (video: MobileVoiceVideo | null) => void,
  native?: Awaited<ReturnType<typeof loadNativeVoiceVisibility>> | undefined,
): CallAudioDevice {
  const peer = new rtc.RTCPeerConnection({ iceServers: [] });
  const video = changed ? new MobileVoiceVideo(() => changed(video ?? null)) : undefined;
  video?.prepare(rtc, native ?? undefined);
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
  };
  try {
    stream.getAudioTracks().forEach(track => {
      peer.addTrack(track, stream);
      track.onended = events.failed;
    });
    bindPeer(peer, received, events, video);
    return {
      prepare(offerer) {
        video?.addPeer('remote', peer, offerer);
        if (video) changed?.(video);
      },
      peer: videoPeer(rtc, peer, video),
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
  video?: MobileVoiceVideo,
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
    else
      video?.receiveTrack(
        'remote',
        track,
        (event as { transceiver?: import('react-native-webrtc').RTCRtpTransceiver })
          .transceiver,
      );
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') events.connected();
    if (['failed', 'closed', 'disconnected'].includes(peer.connectionState))
      events.failed();
  };
}

/** Native descriptions must use the bridge constructors. Adopt incoming video
 * before answering, then publish only after the local answer has been applied. */
function videoPeer(
  rtc: NativeRtc,
  peer: RTCPeerConnection,
  video?: MobileVoiceVideo,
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
    async setLocalDescription(value) {
      await peer.setLocalDescription(value);
      if (value.type === 'answer') await video?.negotiated('remote', false);
    },
    async setRemoteDescription(value) {
      await peer.setRemoteDescription(new rtc.RTCSessionDescription(value));
      await video?.negotiated('remote', value.type === 'offer');
    },
    addIceCandidate: value => peer.addIceCandidate(new rtc.RTCIceCandidate(value)),
  };
}
