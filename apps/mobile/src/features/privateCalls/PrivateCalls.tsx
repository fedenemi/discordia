import { useState, useRef, useMemo, useCallback, type PropsWithChildren } from 'react';
import { AppState, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import {
  PrivateCallsProvider,
  type PrivateCallSession,
  type CallAudioFactory,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { openNativeSocket } from '../../core/mobileChannelMessagesAdapter';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { MobileCallPanel } from './PrivateCallPanel';
import {
  loadNativeVoiceVisibility,
  type NativeVoiceVisibility,
} from '../voice/nativeVoiceVisibility';
import { createMobileCallAudio } from './audio';
import { MobilePrivateVideoContext } from './PrivateVideo';
import type { MobileVoiceVideo } from '../voice/MobileVoiceVideo';

/** A visible Android permission dialog must not end the accepted call. Native
 * Background keeps only a consented presentation and its microphone, stopping
 * camera. Lock/destruction always end the call; older APKs use AppState. Route
 * changes never own this session-wide socket or its media.
 */
export function bindMobileCallLifecycle(
  owner: PrivateCallSession,
  getVideo: () => MobileVoiceVideo | null = () => null,
  observe?: (apply: () => void) => void,
) {
  let live = true;
  let native: NativeVoiceVisibility | null = null;
  const listeners: { remove(): void }[] = [];
  const apply = () => {
    if (AppState.currentState === 'active' && (native?.isVisible() ?? true))
      owner.resume();
    else if (!native?.isVisible()) {
      const video = getVideo();
      if (!video?.keepsCallAlive) owner.suspend();
      else if (video.snapshot.camera.status === 'on' || video.snapshot.camera.pending)
        video.stopCamera();
    }
  };
  void loadNativeVoiceVisibility()
    .then(visibility => {
      if (!live) return;
      native = visibility;
      if (native)
        listeners.push(
          native.addListener('background', apply),
          native.addListener('locked', owner.suspend),
          native.addListener('destroyed', owner.suspend),
        );
      apply();
    })
    .catch(() => {
      if (live) apply();
    });
  observe?.(apply);
  apply();
  const subscription = AppState.addEventListener('change', apply);
  return () => {
    live = false;
    subscription.remove();
    observe?.(() => {});
    listeners.forEach(listener => listener.remove());
  };
}
export function MobilePrivateCalls({
  base,
  names,
  children,
}: PropsWithChildren<{ base: string; names: ProfileSummariesReader }>) {
  const [video, setVideo] = useState<MobileVoiceVideo | null>(null);
  const [, redraw] = useState(0);
  const currentVideo = useRef<MobileVoiceVideo | null>(null);
  const recheck = useRef(() => {});
  const lifecycle = useMemo(
    () => (owner: PrivateCallSession) =>
      bindMobileCallLifecycle(
        owner,
        () => currentVideo.current,
        apply => {
          recheck.current = apply;
        },
      ),
    [],
  );
  const changed = useCallback((value: MobileVoiceVideo | null) => {
    currentVideo.current = value;
    setVideo(value);
    redraw(n => n + 1);
    recheck.current();
  }, []);
  const options = useMemo(
    () => ({
      base,
      refresh: mobileGatewaySession.refresh,
      audio: (events: Parameters<CallAudioFactory>[0]) =>
        createMobileCallAudio(changed)(events),
      open: openNativeSocket,
      createId: randomUUID,
    }),
    [base, changed],
  );
  return (
    <PrivateCallsProvider options={options} bindLifecycle={lifecycle}>
      <MobilePrivateVideoContext.Provider value={{ video }}>
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }}>{children}</View>
          <MobileCallPanel names={names} />
        </View>
      </MobilePrivateVideoContext.Provider>
    </PrivateCallsProvider>
  );
}
