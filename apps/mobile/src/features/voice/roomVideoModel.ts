import type { VoiceRoomVideoView } from '@discordia/shared';

import {
  ownTile,
  type CallVideoTile,
  type CallVideoTiles,
} from '../calls/callVideoModel';
import type { VoiceSeat } from './voiceModel';

/**
 * What a voice room draws above its seats. Shared screens come first because
 * they are what their owners want looked at, then cameras; the first of them
 * takes the large area and the rest are thumbnails, followed by the user's own
 * previews. With only own video on there is no large tile. Video from someone
 * who is no longer seated is dropped: the roster decides who is in the room.
 */
export function roomVideoTiles<Track>(
  view: VoiceRoomVideoView<Track> | undefined,
  seats: readonly VoiceSeat[],
): CallVideoTiles<Track> {
  if (!view) return { small: [] };
  const screens: CallVideoTile<Track>[] = [];
  const cameras: CallVideoTile<Track>[] = [];
  for (const seat of seats) {
    const tracks = view.remote.get(seat.participantId);
    if (!tracks || seat.self) continue;
    if (tracks.screen) {
      screens.push({
        id: `${seat.participantId}-screen`,
        kind: 'screen',
        track: tracks.screen,
        label: `Pantalla de ${seat.name}`,
        own: false,
      });
    }
    if (tracks.camera) {
      cameras.push({
        id: `${seat.participantId}-camera`,
        kind: 'camera',
        track: tracks.camera,
        label: `Cámara de ${seat.name}`,
        own: false,
      });
    }
  }
  const [main, ...small] = [...screens, ...cameras];
  const { camera, screen } = view.local;
  if (camera.track) small.push(ownTile('camera', camera.track));
  if (screen.track) small.push(ownTile('screen', screen.track));
  return { main, small };
}
