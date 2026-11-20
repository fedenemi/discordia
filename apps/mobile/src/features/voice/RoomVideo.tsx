import type {
  VoiceRoomSession,
  VoiceRoomVideoControls,
  VoiceRoomVideoView,
} from '@discordia/shared';
import { useSyncExternalStore } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { MediaStreamTrack } from 'react-native-webrtc';

import { useTheme } from '../../design/theme';
import { useCameraFlip, VideoTile, type VideoButtons } from '../calls/CallVideo';
import { roomVideoTiles } from './roomVideoModel';
import type { VoiceSeat } from './voiceModel';

type Controls = VoiceRoomVideoControls<MediaStreamTrack>;
type VideoView = VoiceRoomVideoView<MediaStreamTrack>;

const idle = () => () => undefined;

export type RoomVideo = VideoButtons &
  Readonly<{
    view?: VideoView;
    /** The own camera is the front one, so its preview is mirrored. */
    front: boolean;
  }>;

/**
 * Video controls of the voice room this device is in, with their live view.
 * The session exposes them once the room's media exists, and the caller
 * re-renders on every room change, so reading them during render is enough to
 * pick up a new room or drop a finished one.
 */
export function useRoomVideo(owner: VoiceRoomSession | null, active: boolean): RoomVideo {
  // The native room factory creates these controls with native tracks.
  const controls = active ? (owner?.video() as Controls | undefined) : undefined;
  const view = useSyncExternalStore(controls?.subscribe ?? idle, () =>
    controls?.getSnapshot(),
  );
  return { controls, view, ...useCameraFlip(view?.local.camera.track) };
}

/**
 * The room's video, above the seats. It takes space only while some video is
 * visible: the large tile for the first shared screen or camera, and a row of
 * thumbnails that scrolls sideways when the room has many.
 */
export function RoomVideoStage({
  video,
  seats,
}: {
  video: RoomVideo;
  seats: readonly VoiceSeat[];
}) {
  const { spacing } = useTheme();
  const { main, small } = roomVideoTiles(video.view, seats);
  if (!main && small.length === 0) return null;
  return (
    <View style={[main ? styles.stage : null, { gap: spacing.sm, padding: spacing.md }]}>
      {main ? <VideoTile key={main.id} tile={main} mirror={false} main /> : null}
      {small.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.strip}
          contentContainerStyle={{ gap: spacing.sm }}>
          {small.map(tile => (
            <VideoTile
              key={tile.id}
              tile={tile}
              mirror={tile.id === 'own-camera' && video.front}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // A little more than the seats get, so the controls stay reachable below.
  stage: { flex: 1.2 },
  strip: { flexGrow: 0 },
});
