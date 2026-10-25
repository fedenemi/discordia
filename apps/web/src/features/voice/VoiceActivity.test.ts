import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceActivity } from './VoiceActivity';

class AudioInput {
  level = 0;
  track = { enabled: true, muted: false, readyState: 'live', stop: vi.fn() };
  getAudioTracks = () => [this.track];
  get stream() {
    return this as unknown as MediaStream;
  }
}

class BrowserAudioContext {
  static instances: BrowserAudioContext[] = [];
  state = 'running';
  inputs: {
    stream: AudioInput;
    source: {
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    };
    analyser: {
      fftSize: number;
      disconnect: ReturnType<typeof vi.fn>;
      getFloatTimeDomainData: ReturnType<typeof vi.fn>;
    };
  }[] = [];
  close = vi.fn().mockResolvedValue(undefined);
  resume = vi.fn().mockResolvedValue(undefined);
  constructor() {
    BrowserAudioContext.instances.push(this);
  }
  createMediaStreamSource(stream: AudioInput) {
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    this.inputs.push({
      stream,
      source,
      analyser: {
        fftSize: 0,
        disconnect: vi.fn(),
        getFloatTimeDomainData: vi.fn((samples: Float32Array) =>
          samples.fill(stream.level),
        ),
      },
    });
    return source;
  }
  createAnalyser() {
    return this.inputs.at(-1)!.analyser;
  }
}

let activity: VoiceActivity;
let changed: ReturnType<typeof vi.fn<() => void>>;
const context = () => BrowserAudioContext.instances[0];

beforeEach(() => {
  vi.useFakeTimers();
  BrowserAudioContext.instances = [];
  vi.stubGlobal('AudioContext', BrowserAudioContext);
  changed = vi.fn();
  activity = new VoiceActivity(changed);
  activity.start();
});

afterEach(() => {
  activity.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('browser voice activity', () => {
  it('follows silence, audio and silence independently for each participation', () => {
    const first = new AudioInput();
    const second = new AudioInput();
    activity.add('first-tab', first.stream);
    activity.add('second-tab', second.stream);
    vi.advanceTimersByTime(80);
    expect(activity.participants.size).toBe(0);
    expect(changed).not.toHaveBeenCalled();

    first.level = 0.04;
    vi.advanceTimersByTime(80);
    expect([...activity.participants]).toEqual(['first-tab']);
    second.level = 0.04;
    vi.advanceTimersByTime(80);
    expect([...activity.participants]).toEqual(['first-tab', 'second-tab']);

    first.level = 0;
    vi.advanceTimersByTime(320);
    expect([...activity.participants]).toEqual(['second-tab']);
    second.level = 0;
    vi.advanceTimersByTime(320);
    expect(activity.participants.size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it('bridges short pauses and uses a lower threshold once active', () => {
    const input = new AudioInput();
    input.level = 0.015;
    activity.add('peer', input.stream);
    vi.advanceTimersByTime(80);
    expect(activity.participants.has('peer')).toBe(false);
    input.level = 0.03;
    vi.advanceTimersByTime(80);
    input.level = 0.015;
    vi.advanceTimersByTime(400);
    expect(activity.participants.has('peer')).toBe(true);
    input.level = 0;
    vi.advanceTimersByTime(160);
    expect(activity.participants.has('peer')).toBe(true);
    vi.advanceTimersByTime(160);
    expect(activity.participants.has('peer')).toBe(false);
  });

  it.each(['disabled', 'muted', 'ended'])(
    'clears %s tracks at the next sample without the release delay',
    (reason) => {
      const input = new AudioInput();
      input.level = 0.04;
      activity.add('peer', input.stream);
      vi.advanceTimersByTime(80);
      expect(activity.participants.has('peer')).toBe(true);
      if (reason === 'disabled') input.track.enabled = false;
      if (reason === 'muted') input.track.muted = true;
      if (reason === 'ended') input.track.readyState = 'ended';
      vi.advanceTimersByTime(80);
      expect(activity.participants.has('peer')).toBe(false);
      expect(changed).toHaveBeenCalledTimes(2);
    },
  );

  it('resumes activity after local unmute without another capture or analyser', () => {
    const input = new AudioInput();
    input.level = 0.04;
    input.track.enabled = false;
    activity.add('peer', input.stream);
    vi.advanceTimersByTime(80);
    input.track.enabled = true;
    vi.advanceTimersByTime(80);
    expect(activity.participants.has('peer')).toBe(true);
    expect(context().inputs).toHaveLength(1);
    expect(input.track.stop).not.toHaveBeenCalled();
  });

  it('releases removed/replaced inputs without stopping tracks owned by the room', () => {
    const previous = new AudioInput();
    previous.level = 0.04;
    activity.add('peer', previous.stream);
    vi.advanceTimersByTime(80);
    const replacement = new AudioInput();
    activity.add('peer', replacement.stream);
    expect(activity.participants.size).toBe(0);
    expect(context().inputs[0].source.disconnect).toHaveBeenCalledOnce();
    expect(context().inputs[0].analyser.disconnect).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(320);
    expect(activity.participants.size).toBe(0);
    replacement.level = 0.04;
    vi.advanceTimersByTime(80);
    expect(activity.participants.has('peer')).toBe(true);
    activity.remove('peer');
    expect(activity.participants.size).toBe(0);
    expect(context().inputs[1].source.disconnect).toHaveBeenCalledOnce();
    expect(previous.track.stop).not.toHaveBeenCalled();
    expect(replacement.track.stop).not.toHaveBeenCalled();
  });

  it('stops sampling, closes the context and removes gesture listeners on teardown', () => {
    const input = new AudioInput();
    input.level = 0.04;
    activity.add('self', input.stream);
    vi.advanceTimersByTime(80);
    activity.stop();
    const calls = changed.mock.calls.length;
    context().state = 'suspended';
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(1000);
    expect(changed).toHaveBeenCalledTimes(calls);
    expect(context().resume).not.toHaveBeenCalled();
    expect(context().close).toHaveBeenCalledOnce();
    expect(context().inputs[0].source.disconnect).toHaveBeenCalledOnce();
    expect(activity.participants.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(input.track.stop).not.toHaveBeenCalled();
  });

  it('keeps a suspended context inactive and retries resume on a later gesture', async () => {
    const input = new AudioInput();
    input.level = 0.04;
    activity.add('self', input.stream);
    context().state = 'suspended';
    context().resume.mockRejectedValueOnce(new Error('gesture required'));
    window.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    vi.advanceTimersByTime(80);
    expect(activity.participants.size).toBe(0);
    window.dispatchEvent(new Event('keydown'));
    expect(context().resume).toHaveBeenCalledTimes(2);
    context().state = 'running';
    vi.advanceTimersByTime(80);
    expect(activity.participants.has('self')).toBe(true);
  });

  it.each(['missing', 'blocked'])(
    'leaves the decoration off when Web Audio is %s',
    (reason) => {
      activity.stop();
      vi.stubGlobal(
        'AudioContext',
        reason === 'missing'
          ? undefined
          : class {
              constructor() {
                throw new Error('unavailable');
              }
            },
      );
      activity = new VoiceActivity(changed);
      expect(() => activity.start()).not.toThrow();
      const input = new AudioInput();
      input.level = 0.04;
      expect(() => activity.add('self', input.stream)).not.toThrow();
      vi.advanceTimersByTime(400);
      expect(activity.participants.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
