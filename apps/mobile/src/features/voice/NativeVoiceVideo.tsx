import { lazy, Suspense, type ComponentType, type ComponentProps } from 'react';
import { Text, type StyleProp, type ViewStyle } from 'react-native';
import { voiceStyles as call } from './voice.styles';

// All participant tiles share one lazy module load. The native module remains
// absent from screens that never join voice; no device is opened by importing it.
type NativeVideoView = (typeof import('react-native-webrtc'))['RTCView'];
const Renderer = lazy<ComponentType<ComponentProps<NativeVideoView>>>(async () => {
  try {
    const RTCView = (await import('react-native-webrtc')).RTCView;
    // Native host names can render as JSX, but React.lazy requires a component.
    return {
      default: (props: ComponentProps<NativeVideoView>) => <RTCView {...props} />,
    };
  } catch {
    return {
      default: () => <Text accessibilityRole="alert">No pudimos mostrar el video.</Text>,
    };
  }
});

/** Render video-only containers so a local preview cannot duplicate microphone
 * playback. Off/ended media removes the view, discarding its last frame; the
 * call's media owner releases the native containers and capture resources.
 */
export function NativeVoiceVideo({
  url,
  own,
  label,
  kind = 'camera',
  style,
}: {
  url: string;
  own: boolean;
  label: string;
  kind?: 'camera' | 'screen';
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Suspense fallback={null}>
      <Renderer
        key={url}
        streamURL={url}
        mirror={own && kind === 'camera'}
        objectFit="contain"
        style={style ?? call.video}
        accessibilityLabel={
          kind === 'screen'
            ? own
              ? 'Tu pantalla'
              : `Pantalla de ${label}`
            : own
              ? 'Tu cámara'
              : `Cámara de ${label}`
        }
      />
    </Suspense>
  );
}
