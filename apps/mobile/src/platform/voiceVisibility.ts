import { requireOptionalNativeModule } from 'expo';
import { AppState } from 'react-native';

type Subscription = { remove(): void };

/** JS surface of the Kotlin module in `modules/voice-visibility`. */
type VoiceVisibilityModule = {
  isVisible(): boolean;
  setCallSpeaker(token: string, enabled: boolean): Promise<boolean>;
  resetCallSpeaker(token: string): Promise<void>;
  startAudioSession(token: string, microphone: boolean, text: string): Promise<void>;
  stopAudioSession(token: string): void;
  addListener(
    event: 'background' | 'locked' | 'destroyed',
    listener: () => void,
  ): Subscription;
};

/**
 * Null in a build without the native module (Expo Go, a stale dev client).
 * Everything below degrades instead of throwing, because voice must still be
 * usable there, only with coarser lifecycle signals.
 */
const native = requireOptionalNativeModule<VoiceVisibilityModule>(
  'DiscordiaVoiceVisibility',
);

/** Why the activity stopped being visible. */
export type HiddenReason = 'background' | 'locked' | 'destroyed';

/**
 * Call `listener` when the app's activity stops being visible: the user
 * switched apps, locked the screen, or the activity was destroyed. The reason
 * matters to live audio: a held audio session survives the first two, nothing
 * survives the third.
 *
 * The native module is preferred over React Native's AppState because Android
 * pauses a still-visible activity for a permission dialog; treating that as
 * "background" would hang up audio while the microphone prompt is on screen.
 * Without the module, AppState's `background` is the closest signal.
 */
export function onHostHidden(listener: (reason: HiddenReason) => void): () => void {
  if (!native) {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') listener('background');
    });
    return () => subscription.remove();
  }
  const subscriptions = (['background', 'locked', 'destroyed'] as const).map(event =>
    native.addListener(event, () => listener(event)),
  );
  return () => subscriptions.forEach(subscription => subscription.remove());
}

/** Whether the app's activity is on screen right now. */
export function hostVisible(): boolean {
  return native ? native.isVisible() : AppState.currentState === 'active';
}

/**
 * The foreground service that lets a room or a call continue while the app is
 * hidden; `undefined` in a build without the native module, where live audio
 * falls back to ending when the app is hidden.
 */
export const nativeAudioSession = native
  ? {
      start: (token: string, microphone: boolean, text: string) =>
        native.startAudioSession(token, microphone, text),
      stop: (token: string) => native.stopAudioSession(token),
    }
  : undefined;

/** Whether the native speaker/earpiece route is available in this build. */
export const callSpeakerAvailable = native !== null;

/**
 * Route private-call audio to the loudspeaker or the earpiece. `token` is a
 * lease: the module restores the previous route only for the lease that set it,
 * so cleanup from an old call cannot undo the route of a newer one. Resolves to
 * whether the loudspeaker is now active; `false` when routing failed or is
 * unavailable.
 */
export async function setCallSpeaker(token: string, enabled: boolean): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.setCallSpeaker(token, enabled);
  } catch {
    return false;
  }
}

export async function resetCallSpeaker(token: string): Promise<void> {
  try {
    await native?.resetCallSpeaker(token);
  } catch {
    // The route is restored again when the module is destroyed.
  }
}
