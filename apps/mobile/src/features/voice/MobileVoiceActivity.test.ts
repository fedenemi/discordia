import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileVoiceActivity } from './MobileVoiceActivity';

function source(id: string, local = false) {
  const input = {
    track: { id, kind: 'audio', enabled: true, muted: false, readyState: 'live' },
    level: 0,
    report: {} as Record<string, unknown>,
    getStats: vi.fn(
      async () =>
        new Map([
          [
            'audio',
            {
              id: `stats-${id}`,
              timestamp: performance.now(),
              type: local ? 'media-source' : 'inbound-rtp',
              kind: 'audio',
              trackIdentifier: id,
              audioLevel: input.level,
              ...input.report,
            },
          ],
        ]),
    ),
  };
  return input;
}

let meter: MobileVoiceActivity;
let changed: ReturnType<typeof vi.fn<() => void>>;
async function sample(ms = 200) {
  await vi.advanceTimersByTimeAsync(ms);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  changed = vi.fn();
  meter = new MobileVoiceActivity(changed);
  meter.start();
});
afterEach(() => {
  meter.stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('native RTP audio meter', () => {
  it('measures local and remote participants independently through silence/sound/silence', async () => {
    const own = source('microphone', true);
    const remote = source('received');
    meter.setSource('self', own, true);
    meter.setSource('peer', remote);
    await sample();
    expect(meter.participants.size).toBe(0);
    own.level = 0.1;
    await sample();
    expect([...meter.participants]).toEqual(['self']);
    remote.level = 0.1;
    await sample();
    expect(meter.participants).toEqual(new Set(['self', 'peer']));
    own.level = remote.level = 0;
    await sample();
    expect(meter.participants.size).toBe(2);
    await sample();
    expect(meter.participants.size).toBe(0);
  });

  it.each(['disabled', 'muted', 'ended'])(
    'clears a %s track without the release delay',
    async state => {
      const input = source('audio');
      input.level = 0.5;
      meter.setSource('participant', input);
      await sample();
      expect(meter.participants.has('participant')).toBe(true);
      if (state === 'disabled') input.track.enabled = false;
      if (state === 'muted') input.track.muted = true;
      if (state === 'ended') input.track.readyState = 'ended';
      await sample();
      expect(meter.participants.size).toBe(0);
      expect(input.getStats).toHaveBeenCalledTimes(1);
    },
  );

  it('uses energy deltas rather than a lifetime average or stale nonzero level', async () => {
    const input = source('audio');
    input.report = {
      audioLevel: undefined,
      totalAudioEnergy: 10,
      totalSamplesDuration: 100,
    };
    meter.setSource('peer', input);
    await sample();
    expect(meter.participants.size).toBe(0);
    input.report = {
      totalAudioEnergy: 10.002,
      totalSamplesDuration: 100.2,
      audioLevel: 0.9,
    };
    await sample();
    expect(meter.participants.has('peer')).toBe(true);
    input.report.totalSamplesDuration = 100.4;
    await sample(400);
    expect(meter.participants.size).toBe(0);
  });

  it.each([
    { type: 'outbound-rtp', packetsSent: 500 },
    { kind: 'video' },
    { trackIdentifier: 'another-track' },
    { timestamp: NaN },
    { audioLevel: undefined, bytesReceived: 500 },
  ])(
    'does not infer audio activity from unrelated or incomplete statistics %j',
    async report => {
      const input = source('audio');
      input.level = 0.8;
      input.report = report;
      meter.setSource('peer', input);
      await sample();
      expect(meter.participants.size).toBe(0);
    },
  );

  it('clears cached reports and counter resets rather than keeping old sound alive', async () => {
    const input = source('audio');
    input.report = { timestamp: 1, audioLevel: 0.4 };
    meter.setSource('peer', input);
    await sample();
    expect(meter.participants.has('peer')).toBe(true);
    await sample();
    expect(meter.participants.size).toBe(0);
    input.report = {
      timestamp: 2,
      totalAudioEnergy: 10,
      totalSamplesDuration: 20,
      audioLevel: 0.4,
    };
    await sample();
    input.report = {
      timestamp: 3,
      totalAudioEnergy: 1,
      totalSamplesDuration: 2,
      audioLevel: 0.4,
    };
    await sample();
    expect(meter.participants.size).toBe(0);
  });

  it('isolates a failed native read from other participants', async () => {
    const failed = source('failed');
    const working = source('working');
    failed.level = working.level = 0.2;
    meter.setSource('failed', failed);
    meter.setSource('working', working);
    await sample();
    failed.getStats.mockRejectedValue(new Error('unavailable'));
    await sample();
    expect([...meter.participants]).toEqual(['working']);
  });

  it('allows one pending read per endpoint and expires a stalled reading', async () => {
    const input = source('audio');
    input.level = 0.2;
    meter.setSource('peer', input);
    await sample();
    input.getStats.mockReturnValue(new Promise(() => {}));
    await sample(800);
    expect(meter.participants.size).toBe(0);
    expect(input.getStats).toHaveBeenCalledTimes(2);
  });

  it('ignores results from a removed/replaced source and after call teardown', async () => {
    const old = source('old');
    let resolve!: (report: Awaited<ReturnType<typeof old.getStats>>) => void;
    old.getStats.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );
    meter.setSource('peer', old);
    await sample();
    meter.remove('peer');
    const replacement = source('new');
    meter.setSource('peer', replacement);
    const calls = changed.mock.calls.length;
    resolve(
      new Map([
        [
          'audio',
          {
            type: 'inbound-rtp',
            kind: 'audio',
            trackIdentifier: 'old',
            id: 'old',
            timestamp: 1,
            audioLevel: 1,
          },
        ],
      ]),
    );
    await sample();
    expect(meter.participants.size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(calls);
    meter.stop();
    await sample(1000);
    expect(replacement.getStats).toHaveBeenCalledTimes(1);
  });

  it('polls no more than five times per second per source, even after repeated start', async () => {
    const input = source('audio');
    meter.setSource('peer', input);
    meter.start();
    await sample(1000);
    expect(input.getStats).toHaveBeenCalledTimes(5);
  });

  it('resets a replaced track even when its RTP endpoint is reused', async () => {
    const input = source('old-track');
    input.level = 0.5;
    meter.setSource('peer', input);
    await sample();
    expect(meter.participants.has('peer')).toBe(true);
    input.track = { ...input.track, id: 'new-track' };
    input.report = { trackIdentifier: 'new-track', audioLevel: 0 };
    meter.setSource('peer', input);
    expect(meter.participants.size).toBe(0);
    await sample();
    expect(meter.participants.size).toBe(0);
  });

  it('does not overlap native reads when mute/unmute rebinds a pending endpoint', async () => {
    const input = source('audio');
    let finish!: (report: Awaited<ReturnType<typeof input.getStats>>) => void;
    input.getStats.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    meter.setSource('peer', input);
    await sample();
    meter.setSource('peer', undefined);
    meter.setSource('peer', input);
    await sample();
    expect(input.getStats).toHaveBeenCalledTimes(1);
    finish(new Map());
    await sample();
    expect(input.getStats).toHaveBeenCalledTimes(2);
  });

  it('ignores a pending native result after the call stops', async () => {
    const input = source('audio');
    let finish!: (report: Awaited<ReturnType<typeof input.getStats>>) => void;
    input.getStats.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    meter.setSource('peer', input);
    await sample();
    meter.stop();
    finish(
      new Map([
        [
          'audio',
          {
            id: 'audio',
            type: 'inbound-rtp',
            kind: 'audio',
            trackIdentifier: 'audio',
            timestamp: performance.now(),
            audioLevel: 0.5,
          },
        ],
      ]),
    );
    await sample();
    expect(meter.participants.size).toBe(0);
    expect(changed).not.toHaveBeenCalled();
    expect(input.getStats).toHaveBeenCalledTimes(1);
  });
});
