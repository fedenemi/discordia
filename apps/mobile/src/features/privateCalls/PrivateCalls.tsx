import { useMemo, type PropsWithChildren } from 'react';
import { AppState, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import {
  PrivateCallsProvider,
  type PrivateCallSession,
  type ProfileSummariesReader,
} from '@discordia/shared';
import { openNativeSocket } from '../../core/mobileChannelMessagesAdapter';
import { mobileGatewaySession } from '../../core/mobileGatewaySession';
import { MobileCallPanel } from './PrivateCallPanel';
import {
  loadNativeVoiceVisibility,
  type NativeVoiceVisibility,
} from '../voice/nativeVoiceVisibility';
import { mobileCallAudio } from './audio';

/** A visible Android permission dialog must not end the accepted call. Native
 * onStop/destruction does end it; older APKs conservatively use AppState. Route
 * changes do not own this session-wide socket or its media.
 */
export function bindMobileCallLifecycle(owner: PrivateCallSession) {
  let live = true;
  let native: NativeVoiceVisibility | null = null;
  let background: { remove(): void } | undefined;
  const apply = () => {
    if (AppState.currentState === 'active') owner.resume();
    else if (!native?.isVisible()) owner.suspend();
  };
  void loadNativeVoiceVisibility()
    .then(visibility => {
      if (!live) return;
      native = visibility;
      background = native?.addListener('background', owner.suspend);
      apply();
    })
    .catch(() => {
      if (live) apply();
    });
  apply();
  const subscription = AppState.addEventListener('change', apply);
  return () => {
    live = false;
    subscription.remove();
    background?.remove();
  };
}
export function MobilePrivateCalls({
  base,
  names,
  children,
}: PropsWithChildren<{ base: string; names: ProfileSummariesReader }>) {
  const options = useMemo(
    () => ({
      base,
      refresh: mobileGatewaySession.refresh,
      audio: mobileCallAudio,
      open: openNativeSocket,
      createId: randomUUID,
    }),
    [base],
  );
  return (
    <PrivateCallsProvider options={options} bindLifecycle={bindMobileCallLifecycle}>
      <View style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>{children}</View>
        <MobileCallPanel names={names} />
      </View>
    </PrivateCallsProvider>
  );
}
