import { createContext, useContext, useEffect } from 'react';
import { View, Text, useWindowDimensions } from 'react-native';
import type { MobileVoiceVideo } from '../voice/MobileVoiceVideo';
import { NativeVoiceVideo } from '../voice/NativeVoiceVideo';
import { ServerButton } from '../servers/ServerControls';
export const MobilePrivateVideoContext = createContext<{
  video: MobileVoiceVideo | null;
}>({ video: null });
/** Render the existing video-only native views; the call adapter retains track
 * ownership, including after navigation and during consented screen sharing. */
type GalleryProps = {
  expanded?: boolean;
  focus?: string | null;
  onFocus?: (id: string | null) => void;
};
export function MobilePrivateVideo({
  name,
  ...gallery
}: { name: string } & GalleryProps) {
  const { video } = useContext(MobilePrivateVideoContext);
  if (!video) return null;
  const s = video.snapshot;
  return (
    <View accessibilityLabel="Video de llamada privada">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <ServerButton
          title={s.camera.status === 'on' ? 'Apagar cámara' : 'Encender cámara'}
          disabled={s.camera.pending}
          onPress={() => {
            if (s.camera.status === 'on') video.stopCamera();
            else
              void import('react-native-webrtc').then(rtc => video.setCamera(true, rtc));
          }}
        />
        <ServerButton
          title={s.screen.status === 'on' ? 'Detener pantalla' : 'Compartir pantalla'}
          disabled={s.screen.pending}
          onPress={() => video.setScreen(s.screen.status !== 'on', true)}
        />
      </View>
      {s.error && <Text accessibilityRole="alert">{s.error}</Text>}
      {s.screenError && <Text accessibilityRole="alert">{s.screenError}</Text>}
      <NativeVideoTiles state={s} name={name} {...gallery} />
    </View>
  );
}

function NativeVideoTiles({
  state,
  name,
  expanded,
  focus,
  onFocus,
}: { state: MobileVoiceVideo['snapshot']; name: string } & GalleryProps) {
  const { height, width } = useWindowDimensions();
  const tiles = nativeTiles(state, name);
  const selected = tiles.some(t => t.id === focus) ? focus : null;
  useEffect(() => {
    if (focus && !selected) onFocus?.(null);
  }, [focus, selected, onFocus]);
  const columns = expanded && !selected && (tiles.length > 2 || width > height) ? 2 : 1;
  const rows = selected ? 1 : Math.ceil(tiles.length / columns);
  const videoHeight = expanded
    ? Math.max(48, (height - 260) / Math.max(1, rows) - 74)
    : 180;
  return (
    <View>
      {selected && <ServerButton title="Ver todas" onPress={() => onFocus?.(null)} />}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {tiles
          .filter(t => !selected || selected === t.id)
          .map(tile => (
            <View
              key={tile.id}
              style={{ width: columns === 2 ? '50%' : '100%', padding: 4 }}>
              <Text style={{ color: '#f4f2ff' }}>{tile.label}</Text>
              <NativeVoiceVideo
                url={tile.url}
                own={tile.own}
                label={name}
                kind={tile.kind}
                style={{ height: videoHeight, width: '100%' }}
              />
              {onFocus && selected !== tile.id && (
                <ServerButton
                  title={'Ampliar ' + tile.label}
                  onPress={() => onFocus(tile.id)}
                />
              )}
            </View>
          ))}
      </View>
    </View>
  );
}

function nativeTiles(state: MobileVoiceVideo['snapshot'], name: string) {
  return [
    ...(state.localCameraUrl
      ? [
          {
            id: 'local-camera',
            url: state.localCameraUrl,
            own: true,
            label: 'Tu cámara',
            kind: 'camera' as const,
          },
        ]
      : []),
    ...(state.localScreenUrl
      ? [
          {
            id: 'local-screen',
            url: state.localScreenUrl,
            own: true,
            label: 'Tu pantalla',
            kind: 'screen' as const,
          },
        ]
      : []),
    ...[...state.remoteCameraUrls].map(([id, url]) => ({
      id: 'camera:' + id,
      url,
      own: false,
      label: 'Cámara de ' + name,
      kind: 'camera' as const,
    })),
    ...[...state.remoteScreenUrls].map(([id, url]) => ({
      id: 'screen:' + id,
      url,
      own: false,
      label: 'Pantalla de ' + name,
      kind: 'screen' as const,
    })),
  ];
}
