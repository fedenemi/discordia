import { MediaStream, type MediaStreamTrack } from 'react-native-webrtc';

/**
 * The native video view renders a stream, not a track, so every shown track
 * needs a wrapper stream. The wrappers live here, not in the components,
 * because of their teardown order: disposing a wrapper whose track was already
 * disposed (the camera released, the peer closed) throws inside the native
 * module and kills the app. Whoever disposes a track therefore drops its
 * wrapper first; a component only ever reads the URL.
 */
const wrappers = new Map<MediaStreamTrack, MediaStream>();

/** URL of the wrapper stream for a track, created on first use. */
export function videoStreamUrl(track: MediaStreamTrack): string {
  let stream = wrappers.get(track);
  if (!stream) {
    stream = new MediaStream([track]);
    wrappers.set(track, stream);
  }
  return stream.toURL();
}

/** Drop one track's wrapper. Call before the track itself is disposed. */
export function dropVideoStream(track: MediaStreamTrack): void {
  const stream = wrappers.get(track);
  if (!stream) return;
  wrappers.delete(track);
  // `false` keeps the track: its capture or its peer still owns it.
  stream.release(false);
}

/** Drop every wrapper. Call before a peer connection is closed. */
export function dropAllVideoStreams(): void {
  [...wrappers.keys()].forEach(dropVideoStream);
}
