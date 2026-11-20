import type {
  VoiceRoomSession,
  VoiceRoomVideoControls,
  VoiceRoomVideoView,
  VoiceRoomView,
} from '@discordia/shared';
import { AnimatePresence } from 'motion/react';
import { useSyncExternalStore } from 'react';

import { VideoTile, type Tile } from './CallVideo';
import type { Names } from './Voice';

type Controls = VoiceRoomVideoControls<MediaStreamTrack>;
type View = VoiceRoomVideoView<MediaStreamTrack>;

const idle = () => () => undefined;

/**
 * Video controls of the joined voice room, with their live view. The session
 * exposes them once the room's media exists, and the caller re-renders on
 * every room change, so reading them during render is enough to pick up a new
 * room or drop a finished one.
 */
export function useRoomVideo(owner: VoiceRoomSession | null, active: boolean) {
  // The browser adapter creates these controls with browser tracks.
  const controls = active
    ? (owner?.video() as Controls | undefined)
    : undefined;
  const view = useSyncExternalStore(controls?.subscribe ?? idle, () =>
    controls?.getSnapshot(),
  );
  return { controls, view };
}

/** Everyone's screens first, then cameras, then your own previews. */
function tiles(view: View, room: VoiceRoomView, names: Names): Tile[] {
  const screens: Tile[] = [];
  const cameras: Tile[] = [];
  for (const participant of room.participants) {
    const id = participant.participant_id;
    const tracks = view.remote.get(id);
    if (!tracks) continue;
    const name = names.get(participant.user_id)?.name ?? 'Participante';
    if (tracks.screen)
      screens.push({
        id: `${id}-screen`,
        track: tracks.screen,
        label: `Pantalla de ${name}`,
      });
    if (tracks.camera)
      cameras.push({
        id: `${id}-camera`,
        track: tracks.camera,
        label: `Cámara de ${name}`,
      });
  }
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
  return [...screens, ...cameras, ...own];
}

/**
 * The room's video area. It exists only while some video is visible, so an
 * audio-only room keeps its avatar grid centred. The first tile (a shared
 * screen when there is one) is the large one; the rest form a strip.
 */
export function RoomVideoStage({
  view,
  room,
  names,
}: {
  view: View | undefined;
  room: VoiceRoomView;
  names: Names;
}) {
  const all = view ? tiles(view, room, names) : [];
  if (all.length === 0) return null;
  // Your own preview never takes the large tile while someone else has video.
  const [main, ...small] = all;
  return (
    <div className="voice-stage" role="group" aria-label="Video del canal">
      <AnimatePresence>
        <VideoTile key={main.id} tile={main} main />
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
