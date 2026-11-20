import type {
  PrivateCallVideoView,
  VoiceVideoKind,
  VoiceVideoSnapshot,
} from '@discordia/shared';

export type CallVideoTile<Track> = Readonly<{
  /** Stable within one stage: the source, prefixed by its owner in a room. */
  id: string;
  /** A shared screen is shown whole; a camera fills its frame. */
  kind: VoiceVideoKind;
  track: Track;
  label: string;
  /** Own front camera reads naturally only when shown like a mirror. */
  own: boolean;
}>;

/** The part a private call and a voice room share: the local sources. */
export type LocalVideoView = Pick<PrivateCallVideoView<unknown>, 'local'>;

/**
 * Turn the camera off because the app is going out of sight: Android does not
 * leave the camera to a hidden app, and a frozen picture would mislead the
 * others. A shared screen stays, since showing other apps is its point.
 */
export function stopCamera(
  video: { getSnapshot(): LocalVideoView; toggle(kind: 'camera'): void } | undefined,
): void {
  if (video?.getSnapshot().local.camera.status === 'on') video.toggle('camera');
}

export type CallVideoTiles<Track> = Readonly<{
  main?: CallVideoTile<Track>;
  small: readonly CallVideoTile<Track>[];
}>;

/**
 * What the call screen draws. The other person's screen share takes the large
 * area because it is what they want looked at; their camera does when it is
 * the only remote video. Everything else, including the own camera and the own
 * shared screen, becomes a thumbnail. With only own video on there is no large
 * tile, so the screen keeps the avatar and shows the previews.
 */
export function callVideoTiles<Track>(
  view: PrivateCallVideoView<Track> | undefined,
  name: string,
): CallVideoTiles<Track> {
  if (!view) return { small: [] };
  const remote: CallVideoTile<Track>[] = [];
  if (view.remote.screen) {
    remote.push({
      id: 'screen',
      kind: 'screen',
      track: view.remote.screen,
      label: `Pantalla de ${name}`,
      own: false,
    });
  }
  if (view.remote.camera) {
    remote.push({
      id: 'camera',
      kind: 'camera',
      track: view.remote.camera,
      label: `Cámara de ${name}`,
      own: false,
    });
  }
  const own = view.local.camera.track;
  const small = remote.slice(1);
  if (own) small.push(ownTile('camera', own));
  const shared = view.local.screen.track;
  if (shared) small.push(ownTile('screen', shared));
  return { main: remote[0], small };
}

/** The preview of one of the user's own sources. */
export function ownTile<Track>(kind: VoiceVideoKind, track: Track): CallVideoTile<Track> {
  return {
    id: `own-${kind}`,
    kind,
    track,
    label: kind === 'camera' ? 'Tu cámara' : 'Tu pantalla',
    own: true,
  };
}

/**
 * Why the camera or the screen is not on, in the user's terms. A refused
 * Android permission and a camera that cannot be opened both end as
 * `capture_failed`, and so does cancelling Android's screen-sharing dialog; any
 * other error means the picture was captured but could not be sent. The camera is reported first: it is the one with a setting to fix.
 */
export function callVideoError(view: LocalVideoView | undefined): string | undefined {
  const camera = view?.local.camera;
  if (camera?.status === 'error') {
    return camera.error === 'capture_failed'
      ? 'No pudimos usar la cámara. Revisá el permiso de cámara de Discordia.'
      : 'No pudimos enviar el video.';
  }
  const screen = view?.local.screen;
  if (screen?.status !== 'error') return undefined;
  return screen.error === 'capture_failed'
    ? 'No se compartió la pantalla. Aceptá el aviso de Android para compartirla.'
    : 'No pudimos enviar tu pantalla.';
}

/** The camera toggle's label; it names what pressing it will do. */
export function cameraToggleLabel(status: VoiceVideoSnapshot<unknown>['status']): string {
  if (status === 'starting') return 'Encendiendo cámara…';
  return status === 'on' ? 'Apagar cámara' : 'Encender cámara';
}

/** The screen-share toggle's label; it names what pressing it will do. */
export function screenToggleLabel(status: VoiceVideoSnapshot<unknown>['status']): string {
  if (status === 'starting') return 'Compartiendo…';
  return status === 'on' ? 'Dejar de compartir' : 'Compartir pantalla';
}
