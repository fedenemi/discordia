import { useEffect, useRef, useState } from 'react';

/** Video never owns audio playback or capture. Even remote elements are muted:
 * the existing call-wide audio elements retain volume and silence controls.
 * Unmounting a hidden/off view discards its frozen frame but does not stop a
 * source that still belongs to the call while browsing another screen.
 */
export function VoiceCamera({
  stream,
  label,
  self,
  kind = 'camera',
}: {
  stream: MediaStream;
  label: string;
  self: boolean;
  kind?: 'camera' | 'screen';
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const element = video.current;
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
    <div className="voice-camera" data-self={self} data-kind={kind}>
      <video
        ref={video}
        autoPlay
        playsInline
        muted
        aria-label={label}
        onPlaying={() => setBlocked(false)}
      />
      {blocked && (
        <button
          type="button"
          onClick={() => {
            void video.current?.play().catch(() => setBlocked(true));
          }}
        >
          Ver video
        </button>
      )}
    </div>
  );
}
