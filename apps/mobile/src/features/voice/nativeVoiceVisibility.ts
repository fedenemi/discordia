import { Platform } from 'react-native';

/** A native visibility signal is narrower than Android's onPause-based AppState.
 * A permission dialog may pause a visible call. A stopped/destroyed host must
 * still end it immediately, including while a permission request is unresolved.
 */
export type NativeVoiceVisibility = Readonly<{
  isVisible(): boolean;
  addListener(event: 'background', listener: () => void): { remove(): void };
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
