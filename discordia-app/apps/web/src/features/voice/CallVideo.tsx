import type {
  PrivateCallSession,
  PrivateCallVideoControls,
  PrivateCallVideoView,
  VoiceVideoKind,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { Icon } from '../../design/icons';
import { popIn } from '../../design/motion';
import { IconButton } from '../../design/primitives';

type Controls = PrivateCallVideoControls<MediaStreamTrack>;
type View = PrivateCallVideoView<MediaStreamTrack>;
/** The part a private call and a voice room share: local sources and a toggle. */
type LocalView = Pick<View, 'available' | 'kinds' | 'local'>;
type Toggle = Pick<Controls, 'toggle'>;

const idle = () => () => undefined;

/**
 * Video controls of the call this device is in, with their live view. The
 * session only exposes them once the call's peer exists, and the caller
 * re-renders on every session change, so reading them during render is enough
 * to pick up a new call or drop a finished one.
 */
export function useCallVideo(owner: PrivateCallSession, active: boolean) {
  // The browser adapter creates these controls with browser tracks.
  const controls = active ? (owner.video() as Controls | undefined) : undefined;
  const view = useSyncExternalStore(controls?.subscribe ?? idle, () =>
    controls?.getSnapshot(),
  );
  return { controls, view };
}

const labels: Record<VoiceVideoKind, { on: string; off: string }> = {
  camera: { on: 'Apagar cámara', off: 'Encender cámara' },
  screen: { on: 'Dejar de compartir pantalla', off: 'Compartir pantalla' },
};

/** Camera and screen toggles; absent when no video can be sent. */
export function CallVideoToggles({
  controls,
  view,
}: {
  controls: Toggle | undefined;
  view: LocalView | undefined;
}) {
  if (!controls || !view?.available) return null;
  return view.kinds.map((kind) => {
    const { status, pending } = view.local[kind];
    const on = status === 'on';
    return (
      <IconButton
        key={kind}
        label={on ? labels[kind].on : labels[kind].off}
        active={on}
        aria-pressed={on}
        // A capture dialog cannot be cancelled from here; wait for its result.
        disabled={pending}
        onClick={() => controls.toggle(kind)}
      >
        <Icon name={kind} />
      </IconButton>
    );
  });
}

/**
 * Why a source is not on, in the user's terms. Cancelling the browser's screen
 * picker is reported the same way as a refusal, so that message stays neutral.
 */
export function callVideoError(
  view: LocalView | undefined,
): string | undefined {
  if (!view) return undefined;
  for (const kind of ['camera', 'screen'] as const) {
    const { status, error } = view.local[kind];
    if (status !== 'error') continue;
    if (error !== 'capture_failed') return 'No pudimos enviar el video.';
    return kind === 'camera'
      ? 'No pudimos usar la cámara. Revisá los permisos del navegador.'
      : 'No se compartió la pantalla.';
  }
  return undefined;
}

export type Tile = {
  id: string;
  track: MediaStreamTrack;
  label: string;
  /** Your own camera is shown mirrored, as a mirror would. */
  mirrored?: boolean;
};

export function VideoTile({ tile, main }: { tile: Tile; main?: boolean }) {
  const element = useRef<HTMLVideoElement>(null);
  const { track } = tile;
  useEffect(() => {
    const video = element.current;
    if (!video) return;
    video.srcObject = new MediaStream([track]);
    return () => {
      video.srcObject = null;
    };
  }, [track]);
  return (
    <motion.figure
      layout
      className={`call-tile ${main ? 'call-tile--main' : ''}`}
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      {/* Muted: call audio has its own element, and autoplay requires it. */}
      <video
        ref={element}
        autoPlay
        playsInline
        muted
        aria-label={tile.label}
        className={tile.mirrored ? 'is-mirrored' : undefined}
      />
      <figcaption>{tile.label}</figcaption>
    </motion.figure>
  );
}

/** Remote screen takes the large tile; a remote camera does when alone. */
function tiles(view: View | undefined, name: string) {
  if (!view) return { main: undefined, small: [] as Tile[] };
  const remote: Tile[] = [];
  if (view.remote.screen)
    remote.push({
      id: 'screen',
      track: view.remote.screen,
      label: `Pantalla de ${name}`,
    });
  if (view.remote.camera)
    remote.push({
      id: 'camera',
      track: view.remote.camera,
      label: `Cámara de ${name}`,
    });
  const own: Tile[] = [];
  const { camera, screen } = view.local;
  if (camera.track)
    own.push({
      id: 'own-camera',
      track: camera.track,
      label: 'Tu cámara',
      mirrored: true,
    });
  if (screen.track)
    own.push({ id: 'own-screen', track: screen.track, label: 'Tu pantalla' });
  return { main: remote[0], small: [...remote.slice(1), ...own] };
}

/**
 * The video area under the call bar. It exists only while some video is
 * visible, so an audio-only call keeps its compact bar.
 */
export function CallVideoStage({
  view,
  name,
}: {
  view: View | undefined;
  name: string;
}) {
  const { main, small } = tiles(view, name);
  if (!main && small.length === 0) return null;
  return (
    <div className="call-stage" role="group" aria-label="Video de la llamada">
      <AnimatePresence>
        {main ? <VideoTile key={main.id} tile={main} main /> : null}
      </AnimatePresence>
      <div className="call-stage__strip">
        <AnimatePresence>
          {small.map((tile) => (
            <VideoTile key={tile.id} tile={tile} />
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
