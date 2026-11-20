import type {
  PrivateCallSession,
  PrivateCallVideoControls,
  PrivateCallVideoView,
} from '@discordia/shared';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { RTCView, type MediaStreamTrack } from 'react-native-webrtc';

import { Button } from '../../design/primitives';
import { useTheme } from '../../design/theme';
import { videoStreamUrl } from '../../platform/videoStreams';
import {
  callVideoTiles,
  cameraToggleLabel,
  screenToggleLabel,
  type CallVideoTile,
} from './callVideoModel';

type Controls = PrivateCallVideoControls<MediaStreamTrack>;
type VideoView = PrivateCallVideoView<MediaStreamTrack>;
type Tile = CallVideoTile<MediaStreamTrack>;

const idle = () => () => undefined;

/** What the camera buttons need; a private call and a voice room both give it. */
export type VideoButtons = Readonly<{
  controls?: Pick<Controls, 'toggle'>;
  view?: Pick<VideoView, 'available' | 'kinds' | 'local'>;
  flip: () => void;
}>;

export type CallVideo = VideoButtons &
  Readonly<{
    view?: VideoView;
    /** The own camera is the front one, so its preview is mirrored. */
    front: boolean;
  }>;

/**
 * Front/back switch for the own camera. Every capture starts on the front
 * camera. Which track was flipped to the back one is remembered by identity,
 * so turning the camera off and on again starts mirrored without a reset step.
 */
export function useCameraFlip(track: MediaStreamTrack | undefined) {
  const [back, setBack] = useState<MediaStreamTrack>();
  const flip = () => {
    if (!track) return;
    // Deprecated in the library but the only switch that keeps the same track,
    // which matters because the track is already published to the peers.
    track._switchCamera();
    setBack(current => (current === track ? undefined : track));
  };
  return { front: !track || back !== track, flip };
}

/**
 * Video controls of the call this device is in, with their live view. The
 * session exposes them only once the call's peer exists, and the caller
 * re-renders on every session change, so reading them during render is enough
 * to pick up a new call or drop a finished one.
 */
export function useCallVideo(owner: PrivateCallSession, active: boolean): CallVideo {
  // The native call factory creates these controls with native tracks.
  const controls = active ? (owner.video() as Controls | undefined) : undefined;
  const view = useSyncExternalStore(controls?.subscribe ?? idle, () =>
    controls?.getSnapshot(),
  );
  return { controls, view, ...useCameraFlip(view?.local.camera.track) };
}

/**
 * Camera toggle, front/back switch and screen share. Absent when no video can
 * be sent (an older client on the other side of a call), so audio looks as before.
 */
export function CallCameraButtons({ video }: { video: VideoButtons }) {
  const { controls, view, flip } = video;
  if (!controls || !view?.available || !view.kinds.includes('camera')) return null;
  const { status, pending } = view.local.camera;
  return (
    <>
      <Button
        variant="ghost"
        label={cameraToggleLabel(status)}
        // The permission dialog cannot be cancelled from here; wait for it.
        disabled={pending}
        onPress={() => controls.toggle('camera')}
      />
      {status === 'on' ? (
        <Button variant="ghost" label="Girar cámara" onPress={flip} />
      ) : null}
      {view.kinds.includes('screen') ? (
        <Button
          variant="ghost"
          label={screenToggleLabel(view.local.screen.status)}
          // Android's own consent dialog is open; wait for its answer.
          disabled={view.local.screen.pending}
          onPress={() => controls.toggle('screen')}
        />
      ) : null}
    </>
  );
}

type TileProps = { tile: Tile; mirror: boolean; main?: boolean };

export function VideoTile({ tile, mirror, main }: TileProps) {
  const { colors, radius } = useTheme();
  const reduced = useReducedMotion();
  // The platform owns the wrapper stream and its teardown order.
  const url = videoStreamUrl(tile.track);
  return (
    <Animated.View
      accessible
      accessibilityRole="image"
      accessibilityLabel={tile.label}
      entering={reduced ? undefined : FadeIn.duration(180)}
      exiting={reduced ? undefined : FadeOut.duration(120)}
      style={[
        main ? styles.main : styles.thumb,
        { backgroundColor: colors.surface1, borderRadius: radius.lg },
      ]}>
      <RTCView
        streamURL={url}
        mirror={mirror}
        // A shared screen must stay whole; a face fills its frame.
        objectFit={tile.kind === 'screen' ? 'contain' : 'cover'}
        zOrder={main ? 0 : 1}
        style={styles.fill}
      />
    </Animated.View>
  );
}

type StageProps = {
  video: CallVideo;
  name: string;
  /** Shown in the large area while nobody else's video is on. */
  children: ReactNode;
};

/**
 * The call screen's centre. Remote video replaces the avatar; thumbnails (the
 * own camera, and the other person's camera while they share their screen) sit
 * in a row below it. An audio-only call renders just the children.
 */
export function CallVideoStage({ video, name, children }: StageProps) {
  const { spacing } = useTheme();
  const { main, small } = callVideoTiles(video.view, name);
  return (
    <View style={[styles.fill, { gap: spacing.md }]}>
      {main ? <VideoTile key={main.id} tile={main} mirror={false} main /> : children}
      {small.length > 0 ? (
        <View style={[styles.strip, { gap: spacing.sm }]}>
          {small.map(tile => (
            <VideoTile
              key={tile.id}
              tile={tile}
              mirror={tile.id === 'own-camera' && video.front}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  main: { flex: 1, overflow: 'hidden' },
  strip: { flexDirection: 'row', justifyContent: 'flex-end' },
  thumb: { width: 96, height: 128, overflow: 'hidden' },
});
