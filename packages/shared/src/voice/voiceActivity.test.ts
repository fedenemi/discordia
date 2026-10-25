import { describe, expect, it } from 'vitest';
import { sampleVoiceActivity } from './voiceActivity';

describe('voice activity timing', () => {
  it('requires measured sound, holds a lower level and releases between words', () => {
    expect(sampleVoiceActivity(0, 0).speaking).toBe(false);
    expect(sampleVoiceActivity(0.019, 0).speaking).toBe(false);
    const started = sampleVoiceActivity(0.02, 100);
    expect(started.speaking).toBe(true);
    const held = sampleVoiceActivity(0.01, 200, started);
    expect(held.lastActive).toBe(200);
    expect(sampleVoiceActivity(0, 449, held).speaking).toBe(true);
    expect(sampleVoiceActivity(0, 450, held).speaking).toBe(false);
  });

  it.each([undefined, NaN, Infinity, -0.1, 1.1])(
    'clears unusable measurement %s immediately',
    (level) => {
      const active = sampleVoiceActivity(0.5, 0);
      const cleared = sampleVoiceActivity(level, 1, active);
      expect(cleared.speaking).toBe(false);
      expect(sampleVoiceActivity(0, 2, cleared).speaking).toBe(false);
    },
  );
});
