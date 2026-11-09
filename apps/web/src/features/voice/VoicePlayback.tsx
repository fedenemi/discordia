import { useEffect, useRef, useState } from 'react';
import type { VoiceRoomSnapshot } from './voiceRoom';
import './voice-connection.css';

/** Playback remains mounted beside the workspace when its channel screen leaves.
 * Native controls stay available if autoplay is blocked, including while browsing
 * another channel. Stream replacement detaches its old element; the call owner
 * alone stops tracks and peers.
 */
export function RemoteAudio({
  stream,
  muted,
  volume,
}: {
  stream: MediaStream;
  muted: boolean;
  volume: number;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  // Apply gain before installing/playing a new stream. Later slider changes do
  // not detach the stream or restart playback, and late streams use the choice.
  useEffect(() => {
    if (audio.current) audio.current.volume = volume;
  }, [volume]);
  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    let active = true;
    element.srcObject = stream;
    void element.play().catch(() => {
      if (active) setBlocked(true);
    });
    return () => {
      active = false;
      element.pause();
      element.srcObject = null;
    };
  }, [stream]);
  return (
    <div className="voice-audio-recovery" hidden={!blocked}>
      {blocked && (
        <p>El navegador pausó el audio. Activá la reproducción acá.</p>
      )}
      <audio
        ref={audio}
        autoPlay
        muted={muted}
        controls={blocked}
        aria-label="Audio de otro participante"
      />
    </div>
  );
}

export function VoicePlayback({
  state,
  muted,
  participantVolumes,
}: {
  state: VoiceRoomSnapshot;
  muted: boolean;
  participantVolumes: ReadonlyMap<string, number>;
}) {
  return (
    <div className="voice-session-playback">
      {[...state.remoteStreams].map(([id, stream]) => (
        <RemoteAudio
          key={id}
          stream={stream}
          muted={muted}
          volume={participantVolumes.get(id) ?? 1}
        />
      ))}
    </div>
  );
}
