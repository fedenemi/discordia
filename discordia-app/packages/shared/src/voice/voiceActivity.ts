export type VoiceActivitySample = Readonly<{
  speaking: boolean;
  lastActive: number;
}>;

/** A small volume gate, not speech recognition or permission to transmit. The
 * lower holding threshold and 250 ms release prevent flicker between words.
 * Missing/unusable media clears immediately; measured silence gets the release.
 * Platforms own measurement and clocks, and keep one sample per participation.
 */
export function sampleVoiceActivity(
  level: number | undefined,
  now: number,
  previous: VoiceActivitySample = { speaking: false, lastActive: -Infinity },
): VoiceActivitySample {
  if (level === undefined || !Number.isFinite(level) || level < 0 || level > 1)
    return { speaking: false, lastActive: -Infinity };
  const lastActive =
    level >= (previous.speaking ? 0.01 : 0.02) ? now : previous.lastActive;
  return { speaking: now - lastActive < 250, lastActive };
}
