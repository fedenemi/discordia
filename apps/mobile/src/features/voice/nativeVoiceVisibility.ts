import { Platform } from 'react-native';

/** A native visibility signal is narrower than Android's onPause-based AppState.
 * A permission dialog may pause a visible call. Background preserves only an
 * active presentation; lock and destruction always retire it. Optional service
 * methods identify rebuilt APKs, so old binaries cannot start screen capture.
 */
export type NativeVoiceVisibility = Readonly<{
  isVisible(): boolean;
  startScreenAudio?(lease: string, microphone: boolean): Promise<void>;
  stopScreenAudio?(lease: string): void;
  addListener(
    event: 'background' | 'locked' | 'destroyed',
    listener: () => void,
  ): { remove(): void };
}>;

/** Old native binaries lack this module; callers retain their conservative
 * AppState shutdown behavior. Load only at explicit join, before any permission
 * or capture. Updating JavaScript cannot deliver this native lifecycle hook.
 */
export async function loadNativeVoiceVisibility(): Promise<NativeVoiceVisibility | null> {
  if (Platform.OS !== 'android') return null;
  const { requireOptionalNativeModule } = await import('expo');
  return requireOptionalNativeModule<NativeVoiceVisibility>('DiscordiaVoiceVisibility');
}
