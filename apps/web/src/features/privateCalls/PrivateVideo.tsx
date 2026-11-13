import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { VoiceVideo } from '../voice/VoiceVideo';

export const PrivateVideoContext = createContext<{ video: VoiceVideo | null }>({
  video: null,
});

/** The panel only borrows video-only streams. Closing a view never stops the
 * peer or its microphone; the selected call driver owns all capture cleanup. */
type GalleryProps = {
  expanded?: boolean;
  focus?: string | null;
  onFocus?: (id: string | null) => void;
};
export function PrivateVideo({
  name,
  ...gallery
}: { name: string } & GalleryProps) {
  const { video } = useContext(PrivateVideoContext);
  if (!video) return null;
  const state = video.snapshot;
  return (
    <section
      className="private-call-video"
      aria-label="Video de llamada privada"
    >
      <div className="private-video-actions">
        <button
          disabled={state.camera.pending}
          onClick={() => video.setCamera(state.camera.status !== 'on')}
        >
          {state.camera.status === 'on' ? 'Apagar cámara' : 'Encender cámara'}
        </button>
        <button
          disabled={state.screen.pending}
          onClick={() => video.setScreen(state.screen.status !== 'on')}
        >
          {state.screen.status === 'on'
            ? 'Detener pantalla'
            : 'Compartir pantalla'}
        </button>
        {state.cameraError && <p role="alert">{state.cameraError}</p>}
        {state.screenError && <p role="alert">{state.screenError}</p>}
      </div>
      <VideoTiles state={state} name={name} {...gallery} />
    </section>
  );
}
function VideoTiles({
  state,
  name,
  expanded,
  focus,
  onFocus,
}: { state: VoiceVideo['snapshot']; name: string } & GalleryProps) {
  const tiles = callTiles(state, name);
  const selected = tiles.some((t) => t.id === focus) ? focus : null;
  useEffect(() => {
    if (focus && !selected) onFocus?.(null);
  }, [focus, selected, onFocus]);
  return (
    <>
      {selected && <button onClick={() => onFocus?.(null)}>Ver todas</button>}
      <div
        className={`private-video-grid ${expanded ? 'is-expanded' : ''} ${selected ? 'is-focused' : ''}`}
      >
        {tiles.map((tile) => (
          <figure key={tile.id} hidden={!!selected && selected !== tile.id}>
            <figcaption>{tile.label}</figcaption>
            <VideoTile stream={tile.stream} label={tile.label} />
            {onFocus && selected !== tile.id && (
              <button
                aria-label={'Ampliar ' + tile.label}
                onClick={() => onFocus(tile.id)}
              >
                Ampliar esta vista
              </button>
            )}
          </figure>
        ))}
      </div>
    </>
  );
}
function VideoTile({ stream, label }: { stream: MediaStream; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const element = ref.current!;
    let live = true;
    element.srcObject = stream;
    void element.play().catch(() => {
      if (live) setBlocked(true);
    });
    return () => {
      live = false;
      element.srcObject = null;
    };
  }, [stream]);
  return (
    <div>
      {blocked && (
        <button
          aria-label={`Reproducir video: ${label}`}
          onClick={() => {
            void ref.current?.play().catch(() => setBlocked(true));
          }}
        >
          Mostrar video
        </button>
      )}
      <video
        ref={ref}
        aria-label={label}
        autoPlay
        playsInline
        muted
        onPlaying={() => setBlocked(false)}
        className="private-video-image"
      />
    </div>
  );
}

function callTiles(state: VoiceVideo['snapshot'], name: string) {
  return [
    ...(state.localCamera
      ? [{ id: 'local-camera', stream: state.localCamera, label: 'Tu cámara' }]
      : []),
    ...(state.localScreen
      ? [
          {
            id: 'local-screen',
            stream: state.localScreen,
            label: 'Tu pantalla',
          },
        ]
      : []),
    ...[...state.remoteCameras].map(([id, stream]) => ({
      id: 'camera:' + id,
      stream,
      label: 'Cámara de ' + name,
    })),
    ...[...state.remoteScreens].map(([id, stream]) => ({
      id: 'screen:' + id,
      stream,
      label: 'Pantalla de ' + name,
    })),
  ];
}
