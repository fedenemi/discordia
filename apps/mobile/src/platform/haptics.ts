import * as Haptics from 'expo-haptics';

/**
 * - `tap`: a light confirmation (reaction toggled, sheet opened by long press).
 * - `step`: one discrete move in a list (reorder).
 * - `joined` / `left`: entering or leaving a voice room or a call.
 */
export type HapticCue = 'tap' | 'step' | 'joined' | 'left';

function play(cue: HapticCue): Promise<void> {
  switch (cue) {
    case 'tap':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    case 'step':
      return Haptics.selectionAsync();
    case 'joined':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    case 'left':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }
}

/**
 * Touch feedback for the few moments that deserve it. It is decoration: a
 * device without a vibrator, a disabled system setting or a missing native
 * module must never surface as an error, so every failure is swallowed.
 */
export function haptic(cue: HapticCue = 'tap'): void {
  try {
    void play(cue).catch(() => undefined);
  } catch {
    // Synchronous failure when the native module is unavailable.
  }
}
